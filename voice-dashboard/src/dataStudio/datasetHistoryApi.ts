import { trackStudioRun } from './studioRunState.ts';
import type { CatalogDataset } from './datasetCatalog';
import type { ScheduleTarget } from './Scheduler';

export function datasetRunTarget(dataset: CatalogDataset): ScheduleTarget | null {
  if (dataset.access_mode === 'STORED') return { type: 'STORED', id: dataset.dataset_id, name: dataset.dataset_name };
  if (dataset.access_mode === 'PARQUET' && dataset.pipeline_id) return { type: 'PIPELINE', id: dataset.pipeline_id, name: dataset.connection_name || dataset.dataset_name };
  return null;
}

async function request<T>(path: string, signal: AbortSignal, body?: unknown): Promise<T> {
  const cookie = document.cookie.split('; ').find(item => item.startsWith('core_csrf='));
  const response = await fetch(`/voice-api/api/studio${path}`, {
    method: body === undefined ? 'GET' : 'POST', credentials: 'include', cache: 'no-store', signal,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': cookie ? decodeURIComponent(cookie.slice(10)) : '' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success !== true) throw Error(result.code || 'DATASET_RUN_UNAVAILABLE');
  return result.data as T;
}

function requestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const value = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

export async function enqueueDatasetRun(target: ScheduleTarget, signal: AbortSignal): Promise<{ run_id?: string }> {
  if (target.type === 'STORED') {
    const result=await request<{run_id:string;status?:string}>(`/datasets/${encodeURIComponent(target.id)}/ingest`, signal, {});
    trackStudioRun('ingest',{...result,dataset_id:target.id,status:result.status||'QUEUED'});return result;
  }
  if (target.type !== 'PIPELINE') throw Error('DATASET_RUN_UNAVAILABLE');
  // Run the latest saved pipeline, not the version of the output being viewed.
  const pipeline = await request<{ version: number }>(`/pipelines/${encodeURIComponent(target.id)}`, signal);
  if (!Number.isSafeInteger(pipeline.version) || pipeline.version < 1) throw Error('PIPELINE_NOT_READY');
  const result=await request<{run_id:string;status:string}>(`/pipelines/${encodeURIComponent(target.id)}/runs`, signal, { version: pipeline.version, request_id: requestId() });
  trackStudioRun('pipeline',{...result,pipeline_id:target.id,version:pipeline.version});return result;
}
