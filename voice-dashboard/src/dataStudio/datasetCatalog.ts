export type CatalogDataset = {
  dataset_id:string;dataset_name:string;connection_id:string;connection_name:string;
  source_schema:string;source_name:string;access_mode:string;storage_status:string;description?:string;
  connector_type?:string;connection_type?:string;origin_type?:string;pipeline_id?:string;row_count?:number;run_id?:string;version?:number;created_at?:string;owner_name?:string;storage_relative_path?:string;refresh_status?:string;
  refresh_error?:string;pipeline_execution_ready?:boolean;last_ingested_at?:string;archived?:boolean;updated_at?:string;effective_role?:string;private_output?:boolean;
};
export const nativeConnectionsTrial = import.meta.env?.VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL === 'YES_LOCAL_ONLY';
export const nativeStoredTrial = nativeConnectionsTrial && import.meta.env?.VITE_STUDIO_NATIVE_PIPELINE_DIRECT === 'YES_LOCAL_ONLY';
export const nativeProviderTrial = import.meta.env?.VITE_STUDIO_PROVIDER === 'postgres';
const nativePipelineOutputsTrial = import.meta.env?.VITE_STUDIO_NATIVE_PIPELINE_DRAFTS === 'YES_LOCAL_ONLY'
  && import.meta.env?.VITE_STUDIO_NATIVE_PIPELINE_RUNTIME === 'YES_LOCAL_ONLY';
export const nativePipelineOutputsBase = '/voice-api/api/studio/native-pipeline-outputs';
export const nativeConnectionsBase = '/voice-api/api/studio/native-connections';

export function isNativeDataset(dataset?: CatalogDataset) {
  return dataset?.origin_type === 'NATIVE_DIRECT';
}
export function isNativeStoredDataset(dataset?: CatalogDataset) {
  return dataset?.origin_type === 'NATIVE_STORED';
}

export function nativeStoredUrl(datasetId: string) {
  return `${nativeConnectionsBase}/stored-datasets/${encodeURIComponent(datasetId)}`;
}

export function isNativePipelineOutput(dataset?: CatalogDataset) {
  return dataset?.origin_type === 'NATIVE_ETL_PIPELINE';
}
export function isDatasetSnapshot(dataset?: CatalogDataset) {
  return dataset?.origin_type === 'BEAM_DATASET_SNAPSHOT';
}

export function nativeDatasetUrl(connectionId: string, datasetId: string) {
  return `${nativeConnectionsBase}/${encodeURIComponent(connectionId)}/direct-datasets/${encodeURIComponent(datasetId)}`;
}

/** Visual provenance classification. ETL outputs are also stored as Parquet;
 * use the ETL icon when the API exposes a pipeline/run association.
 * Do not infer transformations from an output's name. */
export type DatasetKind = 'direct' | 'stored' | 'etl';
export function isQueryDataset(dataset: CatalogDataset) {
  return String(dataset.source_schema || '').toLowerCase() === '__coreanalytics_query__'
    || String(dataset.origin_type || '').toUpperCase() === 'SQL_QUERY';
}
export function datasetKind(dataset: CatalogDataset): DatasetKind {
  const mode = String(dataset.access_mode || '').toUpperCase();
  if (mode === 'DIRECT') return 'direct';
  if (mode === 'STORED') return 'stored';
  if (mode === 'PARQUET' && (dataset.pipeline_id || dataset.origin_type === 'ETL_PIPELINE' || dataset.run_id)) return 'etl';
  return 'stored';
}
export const DATASET_KIND_INFO: Record<DatasetKind, { label: string; detail: string; tooltip: string }> = {
  direct: { label: 'DIRECT', detail: 'Live source', tooltip: 'Data dibaca langsung dari sumber saat digunakan.' },
  stored: { label: 'STORED', detail: 'Materialized', tooltip: 'Data tersimpan sebagai dataset materialized.' },
  etl: { label: 'ETL', detail: 'Pipeline output', tooltip: 'Hasil pipeline yang disimpan sebagai output Parquet.' },
};
export type ParquetOutput = {output_version_id:string;output_name:string;pipeline_name:string;version:number;row_count:number;run_id:string;created_at?:string;pipeline_id?:string;private_output?:boolean;pipeline_execution_ready?:boolean;owner_name?:string;archived?:boolean;effective_role?:string};
export function parquetDatasets(outputs:ParquetOutput[], native = false):CatalogDataset[] {
  return outputs.map(output=>({dataset_id:output.output_version_id.toLowerCase(),dataset_name:output.output_name,
    connection_id:'',connection_name:output.pipeline_name,source_schema:'Pipeline',source_name:`v${output.version} · ${output.run_id.slice(0,8)}`,
    access_mode:'PARQUET',origin_type:native?'NATIVE_ETL_PIPELINE':'ETL_PIPELINE',pipeline_id:output.pipeline_id,storage_status:'READY',row_count:output.row_count,run_id:output.run_id,version:output.version,created_at:output.created_at,owner_name:output.owner_name,archived:output.archived,effective_role:output.effective_role,
    ...(output.private_output === true ? {private_output:true} : {}),
    pipeline_execution_ready:native && output.pipeline_execution_ready === true && output.private_output !== true}));
}
async function get(path:string,signal?:AbortSignal) {
  const response=await fetch('/voice-api/api/studio/'+path,{credentials:'include',cache:'no-store',signal});
  if (response.status === 401) throw Error('AUTH_REQUIRED');
  if (response.status === 403) throw Error('DATA_STUDIO_FORBIDDEN');
  const result=await response.json().catch(()=>({}));
  if (!response.ok || result.success!==true || !Array.isArray(result.data)) throw Error(result.code || 'DATASET_METADATA_UNAVAILABLE');
  const isOutput = path === 'pipelines/outputs' || path.split('?')[0] === 'native-pipeline-outputs';
  if (!result.data.every((item: unknown) => {
    if (!item || typeof item !== 'object') return false;
    const row = item as Record<string, unknown>;
    return isOutput
      ? typeof row.output_version_id === 'string' && !!row.output_version_id && typeof row.run_id === 'string' && !!row.run_id
      : typeof row.dataset_id === 'string' && !!row.dataset_id;
  })) throw Error('DATASET_METADATA_UNAVAILABLE');
  return result.data;
}

// Pipeline preview catalog. Execution readiness is enforced separately.
export function isPipelineParquetInput(dataset?: CatalogDataset) {
  return isNativeStoredDataset(dataset) || isNativePipelineOutput(dataset);
}
export function isPipelineParquetPreviewOnly(dataset?: CatalogDataset) {
  return isPipelineParquetInput(dataset) && !((isNativeStoredDataset(dataset) || isNativePipelineOutput(dataset)) && dataset?.pipeline_execution_ready === true && dataset.storage_status === 'READY' && !dataset.archived);
}
export async function loadPipelinePreviewSources(signal?: AbortSignal): Promise<{items:CatalogDataset[];notice:string}> {
  if (!nativeProviderTrial) return loadDirectSources(signal);
  const {items, notices} = await loadDatasetCatalog(signal, true, {includeArchived:true});
  const eligible = items.filter(d => !isPipelineParquetInput(d) || d.storage_status === 'READY');
  return {items:eligible,notice:[...notices, ...(eligible.length !== items.length ? ['Dataset Stored yang belum READY tidak tersedia untuk preview.'] : [])].join(' ')};
}

export async function loadDirectSources(signal?:AbortSignal):Promise<{items:CatalogDataset[];notice:string}> {
  const requests = nativeProviderTrial ? [] : [get('datasets', signal)];
  if (nativeConnectionsTrial || nativeProviderTrial) requests.push(get('native-connections/dataset-catalog?visibility=all', signal));
  const results = await Promise.allSettled(requests);
  for (const result of results) {
    if (result.status === 'rejected' && /AUTH_REQUIRED|DATA_STUDIO_FORBIDDEN/.test(String(result.reason))) throw result.reason;
  }
  if (results.every(result => result.status === 'rejected')) throw Error('DATASET_METADATA_UNAVAILABLE');
  const unique = new Map<string,CatalogDataset>();
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const dataset of result.value as CatalogDataset[]) {
      if (String(dataset.access_mode || 'DIRECT').toUpperCase() !== 'DIRECT') continue;
      const id = dataset.dataset_id.toLowerCase();
      unique.set(id,{...dataset,dataset_id:id});
    }
  }
  return {items:[...unique.values()],notice:results.some(result=>result.status==='rejected') ? 'Sebagian daftar dataset sumber belum dapat dimuat.' : ''};
}

export function pipelineSourceIssue(dataset: CatalogDataset | undefined) {
  if (dataset?.archived) return 'DATASET_ARCHIVED';
  if (isNativeDataset(dataset) && dataset?.storage_status === 'INACTIVE') return 'NATIVE_CONNECTION_INACTIVE';
  return '';
}

export function pipelineSourceMessage(code: string, dataset?: CatalogDataset) {
  if (code === 'NATIVE_CONNECTION_INACTIVE') {
    const connection = dataset?.connection_name ? ` “${dataset.connection_name}”` : '';
    return `Koneksi sumber${connection} belum aktif. Gunakan Test & Activate di Connections, lalu muat ulang sumber.`;
  }
  if (code === 'PIPELINE_SOURCE_NOT_AVAILABLE') return 'Dataset sumber tidak tersedia. Muat ulang katalog atau pilih dataset lain.';
  if (code === 'DATASET_ARCHIVED') return 'Dataset ini diarsipkan. Pulihkan dataset atau pilih sumber lain.';
  if (code === 'AUTH_REQUIRED' || code === 'DATA_STUDIO_FORBIDDEN') return 'Akses ke dataset tidak tersedia. Periksa sesi dan izin dataset.';
  return `Kolom dataset tidak dapat dimuat (${code}).`;
}

export function datasetSourcePreview(dataset:CatalogDataset|undefined,id:string) {
  if (isNativeStoredDataset(dataset)) return {url:`${nativeStoredUrl(id)}/preview?page=1`,method:'GET'} as const;
  if (isNativePipelineOutput(dataset)) return {url:parquetPreviewUrl(id,1,true),method:'GET'} as const;
  if (dataset && isNativeDataset(dataset)) {
    return {url:`${nativeDatasetUrl(dataset.connection_id,id)}/preview`,method:'POST'} as const;
  }
  if (nativeProviderTrial) throw Error('DATASET_METADATA_UNAVAILABLE');
  return {url:`/voice-api/api/studio/datasets/${encodeURIComponent(id)}/preview?page=1`,method:'GET'} as const;
}
export async function loadArchivedNativeDatasets(signal?:AbortSignal):Promise<{items:CatalogDataset[];notices:string[]}> {
  const [direct,stored,outputs] = await Promise.all([
    get('native-connections/dataset-catalog?visibility=archived',signal),
    nativeStoredTrial ? get('native-connections/stored-datasets?visibility=archived',signal) : Promise.resolve([]),
    nativeProviderTrial || nativePipelineOutputsTrial ? get('native-pipeline-outputs?visibility=archived',signal) : Promise.resolve([]),
  ]);
  return {items:[...direct,...stored,...parquetDatasets(outputs,true)],notices:[]};
}

export async function loadDatasetCatalog(signal?:AbortSignal, includeNative = false,
  { includeArchived = false, fallbackToSnapshot = false } = {}):Promise<{items:CatalogDataset[];notices:string[]}> {
  const nativeCatalogPath = includeArchived ? 'native-connections/dataset-catalog?visibility=all' : 'native-connections/dataset-catalog';
  const storedCatalogPath = includeArchived ? 'native-connections/stored-datasets?visibility=all' : 'native-connections/stored-datasets';
  if (nativeProviderTrial) {
    const [direct, stored, outputs] = await Promise.all([
      get(nativeCatalogPath, signal),
      get(storedCatalogPath, signal),
      get('native-pipeline-outputs', signal),
    ]);
    return { items: [...direct, ...stored, ...parquetDatasets(outputs, true)], notices: [] };
  }
  const nativeStoredRequested = includeNative && nativeStoredTrial;
  const [direct,outputs,native,nativeOutputs,nativeStored]=await Promise.allSettled([
    get('datasets',signal), get('pipelines/outputs',signal),
    includeNative && nativeConnectionsTrial ? get(nativeCatalogPath,signal) : Promise.resolve([]),
    includeNative && nativePipelineOutputsTrial ? get('native-pipeline-outputs',signal) : Promise.resolve([]),
    nativeStoredRequested ? get(storedCatalogPath,signal) : Promise.resolve([]),
  ]);
  for (const result of [direct,outputs,native,nativeOutputs,nativeStored]) if(result.status==='rejected' && /AUTH_REQUIRED|DATA_STUDIO_FORBIDDEN/.test(String(result.reason))) throw result.reason;
  const nativeRequested = includeNative && nativeConnectionsTrial;
  const nativeOutputRequested = includeNative && nativePipelineOutputsTrial;
  let snapshots: CatalogDataset[] = [];
  if (direct.status === 'rejected' && nativeRequested && fallbackToSnapshot && !signal?.aborted) {
    try {
      snapshots = await get('native-connections/dataset-snapshots', signal);
    } catch (error) {
      if (signal?.aborted || /AUTH_REQUIRED|DATA_STUDIO_FORBIDDEN/.test(String(error))) throw error;
    }
  }
  if (direct.status === 'rejected' && outputs.status === 'rejected' &&
      (!nativeRequested || native.status === 'rejected') && (!nativeOutputRequested || nativeOutputs.status === 'rejected') &&
      (!nativeStoredRequested || nativeStored.status === 'rejected') && !snapshots.length) throw direct.reason;
  const items:CatalogDataset[] = direct.status === 'fulfilled' ? direct.value
    .map((item:CatalogDataset)=>({...item,access_mode:String(item.access_mode||'DIRECT').trim().toUpperCase(),dataset_id:item.dataset_id.toLowerCase()})) : [];
  const nativeItems: CatalogDataset[] = native.status === 'fulfilled' ? [...native.value] : [];
  if (nativeStored.status === 'fulfilled') nativeItems.push(...nativeStored.value);
  const nativeIds = new Set(nativeItems.map(item => item.dataset_id.toLowerCase()));
  const merged = [...nativeItems, ...[...items, ...snapshots].filter(item => !nativeIds.has(item.dataset_id))];
  if (outputs.status==='fulfilled') merged.push(...parquetDatasets(outputs.value));
  if (nativeOutputs.status==='fulfilled') {
    const known = new Set(merged.map(item=>item.dataset_id.toLowerCase()));
    merged.push(...parquetDatasets(nativeOutputs.value,true).filter(item=>!known.has(item.dataset_id)));
  }
  const notices=[];
  if (direct.status==='rejected') notices.push(snapshots.length
    ? 'BEAM sedang tidak tersedia. Katalog menampilkan snapshot dataset lama dari PostgreSQL.'
    : 'Dataset yang tersimpan di BEAM belum dapat dimuat.');
  if (native.status==='rejected') notices.push('Dataset Direct native belum dapat dimuat.');
  if (outputs.status==='rejected') notices.push('Daftar hasil pipeline belum dapat dimuat.');
  if (nativeStored.status==='rejected') notices.push('Dataset Stored native belum dapat dimuat.');
  if (nativeOutputs.status==='rejected') notices.push('Daftar hasil pipeline native belum dapat dimuat.');
  return {items:merged,notices};
}
export function datasetSource(dataset:CatalogDataset) {
  return isQueryDataset(dataset) ? `${dataset.connection_name} · SQL Query` : dataset.access_mode==='PARQUET' ? `${dataset.connection_name} · ${dataset.source_name}`:`${dataset.connection_name} · ${dataset.source_schema}.${dataset.source_name}`;
}
export function parquetPreviewUrl(id:string,page:number,native=false) {
  return '/voice-api/api/studio/'+(native?'native-pipeline-outputs/':'pipelines/outputs/')+encodeURIComponent(id)+'/preview?page='+page;
}
