export type RowGrant = { principal_type: 'USER' | 'GROUP'; principal_id: string; values: string[] };
export type RowRecipient = { type: 'USER' | 'GROUP'; id: string };
export type RowPolicy = { recipients: RowRecipient[]; text: string };

export function policiesFromGrants(grants: RowGrant[]): RowPolicy[] {
  const grouped = new Map<string, RowPolicy>();
  for (const grant of grants) {
    const values = [...new Set(grant.values)];
    const key = JSON.stringify([...values].sort());
    const policy = grouped.get(key) || { text: values.join('\n'), recipients: [] };
    policy.recipients.push({ type: grant.principal_type, id: grant.principal_id });
    grouped.set(key, policy);
  }
  return [...grouped.values()];
}

// The API stores one grant per principal. Union overlapping policy rows so
// multiple recipients share the same values without duplicate-principal errors.
export function grantsFromPolicies(policies: RowPolicy[]): RowGrant[] {
  const grants = new Map<string, RowGrant>();
  for (const policy of policies) {
    for (const recipient of policy.recipients) {
      const id = recipient.id.trim().toLowerCase();
      const key = `${recipient.type}:${id}`;
      const grant = grants.get(key) || { principal_type: recipient.type, principal_id: id, values: [] };
      grant.values = [...new Set([...grant.values, ...grantValues(policy.text)])];
      grants.set(key, grant);
    }
  }
  return [...grants.values()];
}
export type RowAccessDraft = { dataset_id: string; version: number; active: boolean; enforcement_ready?: boolean; column: string; grants: RowGrant[] };

// Preserve case and spaces: these values are compared exactly by the readers.
export function grantValues(text: string): string[] {
  return [...new Set(text.split('\n').filter(value => value !== ''))];
}

export function validateDraft(column: string, grants: RowGrant[]): string {
  if (!column.trim() || column.length > 128 || column.includes('\0')) return 'Isi nama kolom teks yang valid (maksimal 128 karakter).';
  const seen = new Set<string>();
  let count = 0;
  for (const grant of grants) {
    if (!['USER', 'GROUP'].includes(grant.principal_type) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(grant.principal_id)) return 'Isi ID user/group dalam format UUID.';
    const key = `${grant.principal_type}:${grant.principal_id.toLowerCase()}`;
    if (seen.has(key)) return 'Gabungkan nilai untuk user/group yang sama dalam satu aturan.';
    seen.add(key);
    if (!grant.values.length || grant.values.some(value => !value || value.length > 256 || value.includes('\0'))) return 'Setiap aturan memerlukan nilai, maksimal 256 karakter per nilai.';
    count += new Set(grant.values).size;
  }
  return grants.length > 1000 || count > 1000 ? 'Maksimal 1.000 aturan dan 1.000 nilai per dataset.' : '';
}

export function rowPolicyPath(datasetId: string, native = false) {
  const base = native ? '/voice-api/api/studio/native-connections/datasets' : '/voice-api/api/studio/datasets';
  return `${base}/${encodeURIComponent(datasetId)}/row-access`;
}

export async function rowDraftRequest<T>(datasetId: string, signal: AbortSignal, body?: unknown, native = false): Promise<T> {
  const cookie = document.cookie.split('; ').find(item => item.startsWith('core_csrf='));
  const response = await fetch(`${rowPolicyPath(datasetId, native)}/draft`, {
    method: body === undefined ? 'GET' : 'PUT', credentials: 'include', cache: 'no-store', signal,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': cookie ? decodeURIComponent(cookie.slice(10)) : '' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success !== true) throw new Error(result.code || 'ROW_ACCESS_LOOKUP_UNAVAILABLE');
  return result.data as T;
}

export async function rowPolicyStateRequest(datasetId: string, signal: AbortSignal, active: boolean, expectedVersion: number, native = false): Promise<{ dataset_id: string; version: number; active: boolean }> {
  const cookie = document.cookie.split('; ').find(item => item.startsWith('core_csrf='));
  const response = await fetch(`${rowPolicyPath(datasetId, native)}/state`, {
    method: 'POST', credentials: 'include', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': cookie ? decodeURIComponent(cookie.slice(10)) : '' },
    body: JSON.stringify({ active, expected_version: expectedVersion }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success !== true) throw Error(result.code || 'ROW_ACCESS_LOOKUP_UNAVAILABLE');
  return result.data;
}
