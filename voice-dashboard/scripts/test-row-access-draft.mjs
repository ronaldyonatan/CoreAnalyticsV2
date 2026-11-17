import test from 'node:test';
import assert from 'node:assert/strict';
import { grantValues, grantsFromPolicies, policiesFromGrants, validateDraft, rowDraftRequest, rowPolicyStateRequest } from '../src/dataStudio/rowAccessDraft.ts';

const id = 'abcdefab-1111-4111-8111-111111111111';
test('one policy round-trips several users and groups through the existing grants API', () => {
  const recipients = [{ type: 'USER', id }, { type: 'USER', id: 'bbbbbbbb-1111-4111-8111-111111111111' }, { type: 'GROUP', id }];
  const policies = [{ recipients, text: '001\n 002 ' }];
  const grants = grantsFromPolicies(policies);
  assert.equal(grants.length, 3);
  assert.equal(validateDraft('HealthcareID', grants), '');
  assert.deepEqual(policiesFromGrants(grants), policies);
});
test('overlapping recipient policies union exact values without duplicate principals', () => {
  const recipients = [{ type: 'USER', id }];
  assert.deepEqual(grantsFromPolicies([{ recipients, text: '001\n 002 ' }, { recipients, text: '001\n002' }]), [
    { principal_type: 'USER', principal_id: id, values: ['001', ' 002 ', '002'] },
  ]);
  const grants = [{ principal_type: 'USER', principal_id: id, values: ['A', 'B'] }, { principal_type: 'GROUP', principal_id: id, values: ['B', 'A'] }];
  assert.equal(policiesFromGrants(grants).length, 1);
});
test('exact values preserve case and whitespace while deduplicating', () => {
  assert.deepEqual(grantValues('Menteng\nMENTENG\n Menteng \n\nMenteng'), ['Menteng', 'MENTENG', ' Menteng ']);
});
test('empty grants remove filter configuration; duplicate principals and malformed values are rejected', () => {
  assert.equal(validateDraft('HealthcareID', []), '');
  const grant = { principal_type: 'USER', principal_id: id, values: ['Menteng'] };
  assert.equal(validateDraft('HealthcareID', [grant, { ...grant, principal_type: 'GROUP' }]), '');
  assert.notEqual(validateDraft('HealthcareID', [grant, { ...grant, principal_id: id.toUpperCase() }]), '');
  for (const bad of [{ ...grant, principal_id: 'invalid' }, { ...grant, values: [] }, { ...grant, values: ['\0'] }, { ...grant, values: ['x'.repeat(257)] }]) {
    assert.notEqual(validateDraft('HealthcareID', [bad]), '');
  }
  assert.notEqual(validateDraft('HealthcareID', [{ ...grant, values: Array.from({ length: 1001 }, (_, i) => String(i)) }]), '');
});
test('draft save uses PUT, CSRF and expected version without activation', async () => {
  const previousFetch = globalThis.fetch;
  const previousDocument = globalThis.document;
  globalThis.document = { cookie: 'core_csrf=draft-token' };
  const body = { column: 'HealthcareID', grants: [], expected_version: 3 };
  globalThis.fetch = async (url, options) => {
    assert.equal(url, `/voice-api/api/studio/datasets/${id}/row-access/draft`);
    assert.equal(options.method, 'PUT');
    assert.equal(options.credentials, 'include');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers['X-CSRF-Token'], 'draft-token');
    assert.deepEqual(JSON.parse(options.body), body);
    return { ok: true, json: async () => ({ success: true, data: { version: 4, active: false } }) };
  };
  try {
    assert.deepEqual(await rowDraftRequest(id, new AbortController().signal, body), { version: 4, active: false });
    globalThis.fetch = async () => ({ ok: false, json: async () => ({ success: false, code: 'ROW_ACCESS_VERSION_CONFLICT' }) });
    await assert.rejects(rowDraftRequest(id, new AbortController().signal, body), /ROW_ACCESS_VERSION_CONFLICT/);
  } finally { globalThis.fetch = previousFetch; if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument; }
});

test('activation uses a separate CSRF-protected POST with the saved version', async () => {
  const previousFetch = globalThis.fetch;
  const previousDocument = globalThis.document;
  globalThis.document = { cookie: 'core_csrf=trial-token' };
  globalThis.fetch = async (url, options) => {
    assert.equal(url, `/voice-api/api/studio/datasets/${id}/row-access/state`);
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'include');
    assert.equal(options.headers['X-CSRF-Token'], 'trial-token');
    assert.deepEqual(JSON.parse(options.body), { active: true, expected_version: 4 });
    return { ok: true, json: async () => ({ success: true, data: { dataset_id: id, version: 5, active: true } }) };
  };
  try {
    assert.deepEqual(await rowPolicyStateRequest(id, new AbortController().signal, true, 4), { dataset_id: id, version: 5, active: true });
    globalThis.fetch = async () => ({ ok: false, json: async () => ({ success: false, code: 'ROW_ACCESS_LOOKUP_UNAVAILABLE' }) });
    await assert.rejects(rowPolicyStateRequest(id, new AbortController().signal, true, 4), /ROW_ACCESS_LOOKUP_UNAVAILABLE/);
  } finally { globalThis.fetch = previousFetch; if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument; }
});
