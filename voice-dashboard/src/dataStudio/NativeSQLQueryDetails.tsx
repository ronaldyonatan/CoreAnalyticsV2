import { sqlQueryError } from './sqlQueryError';
import { useEffect, useRef, useState } from 'react';
import LineageImpact from './LineageImpact';
import { lineageEnabled } from './lineageLoader';
import SqlQueryWorkbench from './SqlQueryWorkbench';
import { nativeConnectionsBase, nativeStoredUrl } from './datasetCatalog';
import type { SqlRelation } from './sqlCompletionScope';

type Definition = {version:number; query:string; connection_id:string};
type Preview = {columns:string[];rows:unknown[][];has_more:boolean};

function csrf() { const value = document.cookie.split('; ').find(item => item.startsWith('core_csrf=')); return value ? decodeURIComponent(value.slice(10)) : ''; }
async function request(url:string, method='GET', body?:unknown, signal?:AbortSignal) {
  const response=await fetch(url,{method,credentials:'include',cache:'no-store',signal,
    headers:body ? {'Content-Type':'application/json','X-CSRF-Token':csrf()} : {},body:body ? JSON.stringify(body) : undefined});
  const result=await response.json().catch(()=>({}));
  if(!response.ok || result.success===false) throw new Error(result.code || `HTTP_${response.status}`);
  return result.data;
}

export default function NativeSQLQueryDetails({datasetId, datasetName, pending, onDirtyChange, onChanged}: {
  datasetId:string; datasetName:string; pending:boolean; onDirtyChange:(dirty:boolean)=>void; onChanged?:()=>Promise<void>;
}) {
  const [definition,setDefinition]=useState<Definition|null>(null);
  const [query,setQuery]=useState('');
  const [preview,setPreview]=useState<Preview|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const previewRevision=useRef(0);
  const [editing,setEditing]=useState(false);
  const url=`${nativeStoredUrl(datasetId)}/sql-query`;
  useEffect(()=>{
    const controller=new AbortController();
    request(url,'GET',undefined,controller.signal).then((data:Definition)=>{setDefinition(data);setQuery(data.query);})
      .catch(err=>{if(!controller.signal.aborted)setError(err instanceof Error ? err.message : 'QUERY_UNAVAILABLE');});
    return ()=>controller.abort();
  },[url]);
  async function search(prefix:string, signal:AbortSignal, relation?:SqlRelation) {
    if(!definition) return [];
    const params=new URLSearchParams({q:prefix});
    if(relation) {params.set('table',relation.table);if(relation.schema)params.set('schema',relation.schema);}
    const data=await request(`${nativeConnectionsBase}/${encodeURIComponent(definition.connection_id)}/sql-query-column-search?${params}`,'GET',undefined,signal);
    return Array.isArray(data?.items) ? data.items : [];
  }
  async function runPreview() {
    if(!definition || !query.trim() || busy) return;
    setBusy(true);setError('');setPreview(null);
    const revision=++previewRevision.current;
    try { const result=await request(`${nativeConnectionsBase}/${encodeURIComponent(definition.connection_id)}/sql-query-preview`,'POST',{query}); if(revision===previewRevision.current)setPreview(result); }
    catch(err) {setError(err instanceof Error ? err.message : 'QUERY_PREVIEW_UNAVAILABLE');}
    finally {setBusy(false);}
  }
  async function save() {
    if(!definition || !query.trim() || busy || pending || query===definition.query) return;
    setBusy(true);setError('');setNotice('');
    try {
      const result=await request(url,'PUT',{query,expected_version:definition.version});
      setDefinition({...definition,version:result.version,query});onDirtyChange(false);setEditing(false);
      try {
        await request(`${nativeStoredUrl(datasetId)}/refresh`,'POST',{request_id:crypto.randomUUID()});
        setNotice('Query tersimpan dan refresh data masuk antrean.');
      } catch {setNotice('Query tersimpan, tetapi refresh belum masuk antrean. Jalankan Refresh data dari Overview.');}
      await onChanged?.();
    } catch(err) {setError(err instanceof Error ? err.message : 'QUERY_SAVE_UNAVAILABLE');}
    finally {setBusy(false);}
  }
  const message=error==='NATIVE_DATASET_VERSION_CONFLICT' ? 'Query telah diubah di sesi lain. Muat ulang dataset sebelum menyimpan.'
    : error==='NATIVE_DATASET_JOB_ACTIVE' ? 'Tunggu ingest yang sedang berjalan selesai sebelum mengubah query.'
    : error ? sqlQueryError(error) ?? `Permintaan tidak dapat diselesaikan: ${error}.` : '';
  return <section className="dataset-overview-panel" aria-label="Query dataset">
    <h2>SQL Query</h2>
    <p>Perubahan disimpan sebagai versi baru dan data diperbarui melalui ingest.</p>
    {!definition && !error && <p role="status">Memuat query…</p>}
    {definition && !editing && <><pre className="dataset-saved-query" aria-label="Query tersimpan"><code>{definition.query}</code></pre>
      <button type="button" className="datasets-action" disabled={busy || pending} onClick={()=>{setEditing(true);setNotice('');setError('');}}>Edit query</button></>}
    {definition && editing && <><SqlQueryWorkbench value={query} onChange={value=>{previewRevision.current++;setQuery(value);setPreview(null);onDirtyChange(value!==definition.query);}}
      onRun={()=>void runPreview()} busy={busy} preview={preview} knownColumns={preview?.columns ?? []} sourceColumns={{}} sources={[]}
      searchColumns={search} connectionType="sqlserver" error={message} usesConnectionCredentials saveAvailable nativeReadonlyTrial/>
      {lineageEnabled&&<LineageImpact compact queryEdit previewColumns={preview?.columns} root={{kind:'dataset',id:datasetId,name:datasetName}}/>}
      <div className="ea-actions"><button type="button" className="datasets-action" disabled={busy} onClick={()=>{setQuery(definition.query);setPreview(null);setEditing(false);setError('');onDirtyChange(false);}}>Batal</button><button type="button" className="datasets-action" disabled={busy || pending || !query.trim() || query===definition.query} onClick={()=>void save()}>{busy ? 'Menyimpan…' : 'Save changes & refresh data'}</button></div></>}
    {definition && pending && <p role="status">Tunggu ingest yang sedang berjalan selesai sebelum mengubah query.</p>}
    {!definition && message && <p role="alert">{message}</p>}{notice && <p role="status">{notice}</p>}
  </section>;
}
