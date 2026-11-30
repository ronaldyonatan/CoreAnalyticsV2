import { useEffect, useState } from 'react';
import { nativeConnectionsTrial, nativeProviderTrial } from './datasetCatalog';
import { pipelineDraftTrial } from './pipelineClient';
const nativeDestination = nativeProviderTrial || (nativeConnectionsTrial && pipelineDraftTrial);
async function nativeCollections(connectionId:string) {
 const items:{name:string;fields:{name:string;type:string}[]}[]=[];
 for(let offset=0;offset<=100000;offset+=50){
  const page=await api(`native-connections/${encodeURIComponent(connectionId)}/sources?offset=${offset}`);
  if(!Array.isArray(page?.items)||typeof page.has_more!=='boolean')throw Error('DESTINATION_CATALOG_INVALID');
  for(const item of page.items){if(typeof item?.name!=='string')throw Error('DESTINATION_CATALOG_INVALID');items.push({name:item.name,fields:[]});}
  if(!page.has_more)return items;
  if(!page.items.length)throw Error('DESTINATION_CATALOG_INVALID');
 }
 throw Error('DESTINATION_CATALOG_LIMIT');
}
type TypesenseOnlyConfig = { kind:'typesense';connection_id:string;collection:string;mode:'create'|'upsert'|'update'|'full_refresh';id_column:string;mapping:Record<string,string>;batch_size:number;alias:string|null };
export type RelationalKind = 'sqlserver'|'postgresql'|'azure_sql'|'mysql'|'mariadb';
export type RelationalConfig = {kind:RelationalKind;connection_id:string;schema:string;table:string;mode:'append'|'upsert';key_columns:string[];mapping:Record<string,string>;batch_size:number};
// Keep the existing imported type name as a compatibility alias for pipeline graph types.
export type TypesenseConfig = TypesenseOnlyConfig | RelationalConfig;
const relationalNames:Record<RelationalKind,string>={sqlserver:'SQL Server',postgresql:'PostgreSQL',azure_sql:'Azure SQL Database',mysql:'MySQL',mariadb:'MariaDB'};
async function api(path:string,body?:unknown){const cookie=document.cookie.split('; ').find(item=>item.startsWith('core_csrf='));const response=await fetch('/voice-api/api/studio/'+path,{method:body===undefined?'GET':'POST',credentials:'include',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':cookie?decodeURIComponent(cookie.slice(10)):''},body:body===undefined?undefined:JSON.stringify(body)});const result=await response.json();if(!response.ok||!result.success)throw Error(result.code||'DESTINATION_UNAVAILABLE');return result.data;}
function TypesenseFields({value,columns,onChange}:{value:TypesenseOnlyConfig;columns:string[];onChange:(value:TypesenseOnlyConfig)=>void}){
 const [connections,setConnections]=useState<{connection_id:string;connection_name:string}[]>([]),[collections,setCollections]=useState<{name:string;fields:{name:string;type:string}[]}[]>([]),[error,setError]=useState(''),[newName,setNewName]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{let live=true;api(nativeDestination?'native-connections':'connections').then(data=>{if(live)setConnections(data.filter((item:{connection_type:string;is_active:boolean})=>item.connection_type?.toLowerCase()==='typesense'&&item.is_active));}).catch(failure=>{if(live)setError(failure.message);});return()=>{live=false;};},[]);
 useEffect(()=>{setCollections([]);if(!value?.connection_id)return;let live=true;setBusy(true);setError('');(nativeDestination?nativeCollections(value.connection_id):api(`destinations/${value.connection_id}/collections`)).then(data=>{if(live)setCollections(data);}).catch(failure=>{if(live)setError(failure.message);}).finally(()=>{if(live)setBusy(false);});return()=>{live=false;};},[value?.connection_id]);
 function change(patch:Partial<TypesenseOnlyConfig>){if(value)onChange({...value,...patch});}
 async function create(){if(!value||nativeDestination)return;setBusy(true);setError('');try{const created=await api(`destinations/${value.connection_id}/collections`,{name:newName,fields:[{name:'.*',type:'auto'}]});setCollections(previous=>[...previous,created]);change({collection:created.name});setNewName('');}catch(failure){setError(failure instanceof Error?failure.message:'Collection gagal dibuat');}finally{setBusy(false);}}
 const schema=collections.find(item=>item.name===value?.collection);
 return <>{value&&<>
 <label>Connection<select value={value.connection_id} onChange={event=>change({connection_id:event.target.value,collection:''})}><option value="">Pilih koneksi Typesense…</option>{connections.map(item=><option key={item.connection_id} value={item.connection_id}>{item.connection_name}</option>)}</select></label>
 <label>Collection<select disabled={busy} value={value.collection} onChange={event=>change({collection:event.target.value})}><option value="">Pilih collection…</option>{collections.map(item=><option key={item.name}>{item.name}</option>)}</select></label>
 {schema&&schema.fields.length>0&&<small>{schema.fields.map(field=>`${field.name}: ${field.type}`).join(' · ')}</small>}
 {!nativeDestination&&<details><summary>Collection baru (auto schema)</summary><input aria-label="Nama collection baru" value={newName} onChange={event=>setNewName(event.target.value)}/><button type="button" disabled={!newName||busy||!value.connection_id} onClick={()=>void create()}>Buat collection</button><small>Memerlukan izin edit koneksi. Nilai yang diimpor tetap divalidasi oleh Typesense.</small></details>}
 <div className="integration-fields"><label>Document ID<select value={value.id_column} onChange={event=>change({id_column:event.target.value})}><option value="">Pilih kolom ID stabil…</option>{columns.map(column=><option key={column}>{column}</option>)}</select></label><label>Write mode<select value={value.mode} onChange={event=>change({mode:event.target.value as TypesenseOnlyConfig['mode'],alias:event.target.value==='full_refresh'?'':null})}>{(nativeDestination?['create','upsert']:['create','upsert','update','full_refresh']).map(mode=><option key={mode} value={mode}>{mode==='create'?'Append (create)':mode==='upsert'?'Upsert':mode}</option>)}</select></label><label>Batch size<input type="number" min={1} max={1000} value={value.batch_size} onChange={event=>change({batch_size:Number(event.target.value)})}/></label></div>
 {value.mode==='full_refresh'&&<label>Alias<input value={value.alias||''} onChange={event=>change({alias:event.target.value})}/><small>Collection berversi baru; alias dipindah hanya bila semua dokumen berhasil.</small></label>}
 <strong>Field mapping</strong>{columns.map(column=><label key={column}>{column}<input placeholder="Kosongkan untuk tidak dikirim" value={value.mapping[column]??''} onChange={event=>{const next={...value.mapping};if(event.target.value)next[column]=event.target.value;else delete next[column];change({mapping:next});}}/></label>)}<small>{nativeDestination?'Native Typesense — Preview tidak menulis data. Run mengirim dokumen ke collection existing. Append menolak ID yang sudah ada; Upsert mengganti dokumen berdasarkan ID.':'Output dikirim langsung ke Typesense. Hanya staging sementara dan ringkasan run disimpan.'}</small>
 </>}{error&&<p role="alert">{error}</p>}</>;
}


function RelationalFields({value,columns,onChange}:{value:RelationalConfig;columns:string[];onChange:(value:RelationalConfig)=>void}){
 const [connections,setConnections]=useState<{connection_id:string;connection_name:string;database_name:string}[]>([]);
 const [tables,setTables]=useState<{schema:string;name:string;type:string}[]>([]);
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[search,setSearch]=useState('');
 const [offset,setOffset]=useState(0),[more,setMore]=useState(false);
 useEffect(()=>{let live=true;setConnections([]);setError('');api('native-connections').then(data=>{if(live)setConnections(data.filter((item:{connection_type:string;is_active:boolean})=>item.connection_type===value.kind&&item.is_active));}).catch(()=>{if(live)setError('DESTINATION_CONNECTION_UNAVAILABLE');});return()=>{live=false;};},[value.kind]);
 useEffect(()=>{let live=true;setTables([]);setMore(false);setError('');if(!value.connection_id){setBusy(false);return;}
  setBusy(true);api(`native-connections/${encodeURIComponent(value.connection_id)}/sources?q=${encodeURIComponent(search)}&offset=${offset}`).then(data=>{if(live){setTables(data.items.filter((item:{type:string})=>item.type==='BASE TABLE'));setMore(data.has_more===true);}}).catch(()=>{if(live)setError('DESTINATION_TABLES_UNAVAILABLE');}).finally(()=>{if(live)setBusy(false);});return()=>{live=false;};},[value.connection_id,search,offset]);
 function change(patch:Partial<RelationalConfig>){onChange({...value,...patch});}
 const tableKey=JSON.stringify([value.schema,value.table]);
 return <>
  <label>Connection<select value={value.connection_id} onChange={event=>{setSearch('');setOffset(0);change({connection_id:event.target.value,schema:'',table:''});}}><option value="">Pilih koneksi…</option>{connections.map(item=><option key={item.connection_id} value={item.connection_id}>{item.connection_name}</option>)}</select></label>
  <label>Cari tabel<input value={search} disabled={!value.connection_id} maxLength={128} onChange={event=>{setSearch(event.target.value);setOffset(0);}} placeholder="Schema / table"/></label>
  <label>Target table<select value={tableKey} disabled={!value.connection_id||busy} onChange={event=>{const [schema,table]=JSON.parse(event.target.value);change({schema,table});}}><option value={JSON.stringify(['',''])}>Pilih tabel existing…</option>{value.table&&!tables.some(item=>item.name===value.table&&item.schema===value.schema)&&<option value={tableKey}>{value.schema}.{value.table}</option>}{tables.map(item=><option key={JSON.stringify([item.schema,item.name])} value={JSON.stringify([item.schema,item.name])}>{item.schema}.{item.name}</option>)}</select></label>
  {(offset>0||more)&&<div className="integration-fields"><button type="button" disabled={offset===0||busy} onClick={()=>setOffset(v=>Math.max(0,v-50))}>Previous</button><button type="button" disabled={!more||busy} onClick={()=>setOffset(v=>v+50)}>Next</button></div>}
  <div className="integration-fields"><label>Write mode<select value={value.mode} onChange={event=>change({mode:event.target.value as RelationalConfig['mode'],key_columns:[]})}><option value="append">Append</option><option value="upsert">Upsert</option></select></label><label>Batch size<input type="number" min={1} max={1000} value={value.batch_size} onChange={event=>change({batch_size:Number(event.target.value)})}/></label></div>
  <strong>Field mapping</strong>{columns.map(column=><label key={column}>{column}<input placeholder="Kolom tabel tujuan" value={value.mapping[column]??''} onChange={event=>{const next={...value.mapping};if(event.target.value)next[column]=event.target.value;else delete next[column];change({mapping:next,key_columns:value.key_columns.filter(k=>Object.values(next).includes(k))});}}/></label>)}
  {value.mode==='upsert'&&<><strong>Primary key (target)</strong>{Object.values(value.mapping).filter(Boolean).map(column=><label key={column}><input type="checkbox" checked={value.key_columns.includes(column)} onChange={event=>change({key_columns:event.target.checked?[...value.key_columns,column]:value.key_columns.filter(k=>k!==column)})}/>{column}</label>)}<small>Pilih seluruh kolom primary key tabel tujuan. ID null/duplikat ditolak.</small></>}
  <small>Preview tidak menulis data. Run menggunakan koneksi existing dan tabel yang sudah tersedia; tidak membuat atau mengubah schema.</small>{error&&<p role="alert">{error}</p>}
 </>;
}

export default function TypesenseDestinationEditor({value,columns,onChange}:{value?:TypesenseConfig;columns:string[];onChange:(value:TypesenseConfig|undefined)=>void}){
 function select(kind:string){
  if(kind==='parquet'){onChange(undefined);return;}
  const mapping=Object.fromEntries(columns.map(name=>[name,name]));
  if(kind==='typesense'){onChange({kind,connection_id:'',collection:'',mode:'upsert',id_column:'',mapping,batch_size:200,alias:null});return;}
  if(Object.prototype.hasOwnProperty.call(relationalNames,kind))onChange({kind:kind as RelationalKind,connection_id:'',schema:'',table:'',mode:'append',key_columns:[],mapping,batch_size:200});
 }
 return <div className="integration-editor"><label>Destination<select value={value?.kind??'parquet'} onChange={event=>select(event.target.value)}><option value="parquet">CoreAnalytics Store / Parquet</option><option value="typesense">Typesense</option>{nativeDestination&&Object.entries(relationalNames).map(([kind,name])=><option key={kind} value={kind}>{name}</option>)}</select></label>
 {value?.kind==='typesense'&&<TypesenseFields value={value} columns={columns} onChange={onChange}/>}
 {value&&value.kind!=='typesense'&&<RelationalFields value={value} columns={columns} onChange={onChange}/>}
 </div>;
}
