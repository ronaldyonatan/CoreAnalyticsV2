import {useEffect,useState} from 'react';
import {Bookmark,ChartNoAxesCombined,FolderOpen,LockKeyhole,Share2,Trash2,UserRoundPlus} from 'lucide-react';
import {isNativePipelineOutput,type CatalogDataset} from './datasetCatalog';
import {labels,requestAnalysis,type Config,type Meta,type Mode,type Pivot} from './datasetAnalysis';
import type {Contribution,Ranking} from './pivotAnalysis';
import type {LiveChart,SavedPivotChart} from './pivotChartData';
import AnalysisChartEditor,{type ChartPreview} from './AnalysisChartEditor';
import HealthFolder from './HealthFolder';
import './data-health.css';

export type AnalysisView={config:Config;mode:Mode;ranking:Ranking;measure:number;share:Contribution;totals:boolean;subtotals:boolean;pinned:boolean;chart?:SavedPivotChart};
type Ref={id:string;revision:number};
export type AnalysisItem=Ref & {mine:boolean;title:string;owner:string;mode:Mode;updated:string};
type Person={id:string;name:string;shared:boolean};
type Action='save'|'library'|'share'|'delete'|'chart';
type Props={
  organizationLoader?:typeof requestAnalysis;
  url:string;dataset:CatalogDataset;meta:Meta;copy:ReturnType<typeof labels>;view:AnalysisView;
  liveChart?:LiveChart;pivot?:Pivot;ready:boolean;busy:boolean;active?:AnalysisItem;
  getPivotChart:(result:Pivot)=>SavedPivotChart;
  select:(item?:AnalysisItem,view?:AnalysisView)=>void;
};
const refOf=({id,revision}:Ref)=>({id,revision});
const chartApi='/voice-api/api/studio/native-charts';


export default function AnalysisActions(props:Props){
  const {view,ready,active,busy,copy:{t}}=props;
  const [dialog,setDialog]=useState<Action>();
  const [notice,setNotice]=useState('');
  const chartHint=t('Gunakan Pivot Table untuk membuat grafik.','Use Pivot Table to create a chart.');
  useEffect(()=>setNotice(''),[view.config,view.mode]);
  return <>
    <button className="az-saved" disabled={busy} onClick={()=>setDialog('library')}><FolderOpen size={15}/>{t('Tersimpan','Saved')}</button>
    <button className="az-save" disabled={!ready} onClick={()=>setDialog('save')}><Bookmark size={15}/>{t('Simpan','Save')}</button>
    {!props.organizationLoader&&<button className="az-chart" disabled={!ready||!props.pivot?.matched} title={view.mode==='sheet'?chartHint:undefined}
      onClick={()=>setDialog('chart')}><ChartNoAxesCombined size={16}/>{t('Buat chart','Create chart')}</button>}
    {(notice||active)&&<div className="az-notice" role="status">
      {active&&<><b>{active.title}</b>{active.mine?t('Milik saya','Mine'):t('Dari ','From ')+active.owner+' · '+t('Hanya baca','Read only')}
        {active.mine&&<button onClick={()=>setDialog('share')}><Share2 size={14}/>{t('Bagikan','Share')}</button>}</>}
      {notice}
    </div>}
    {dialog&&<AnalysisDialog {...props} initial={dialog} close={(msg='')=>{setNotice(msg);setDialog(undefined)}}/>}
  </>;
}

function AnalysisDialog({organizationLoader,initial,active,url,view,copy,select,close,meta,pivot,dataset,liveChart,getPivotChart}:Props&{initial:Action;close:(notice?:string)=>void}){
  const {t,messages}=copy;
  const [page,setPage]=useState(initial);
  const [item,setItem]=useState(active);
  const [list,setList]=useState<AnalysisItem[]>();
  const [users,setUsers]=useState<Person[]>();
  const [term,setTerm]=useState('');
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [name,setName]=useState(active?.title??(initial==='chart'?dataset.dataset_name+' · '+(view.config.values[0]?.name||'Count'):''));
  const [replace,setReplace]=useState(!!active?.mine);
  const [preview,setPreview]=useState<ChartPreview>();
  const endpoint=url+'/saved';
  const loadAnalysis=organizationLoader??requestAnalysis;
  const names={library:t('Analisis tersimpan','Saved analyses'),save:t('Simpan analisis','Save analysis'),chart:t('Simpan ke Chart Library','Save to Chart Library'),
    share:t('Bagikan analisis','Share analysis'),delete:t('Hapus analisis','Delete analysis')};
  function explain(e:Error){
    const errors:Record<string,string>={
      ANALYZE_RECIPIENT_DENIED:organizationLoader?t('Pilih anggota organisasi yang memiliki akses ke sumber data ini.','Select an organization member with access to this source.'):t('Penerima perlu akses menu Datasets dan izin membaca data ini. Akses Viewer pada metadata saja belum cukup.','Recipient needs Datasets and permission to read this data. Metadata access alone is insufficient.'),
      ANALYZE_CONFLICT:t('Analisis berubah. Buka kembali dari Tersimpan.','Analysis changed. Reopen it from Saved.'),
      ANALYZE_INVALID:t('Pengaturan tidak sesuai dengan kolom dataset saat ini.','Settings do not match the current dataset fields.'),
      DATA_STUDIO_FORBIDDEN:t('Anda perlu akses Chart Library.','Chart Library access required.'),
    };
    return errors[e.message]||messages[e.message]||t('Permintaan gagal. Periksa akses dan coba lagi.','Request failed. Check access and try again.');
  }
  useEffect(()=>{
    const controller=new AbortController();
    const signal=controller.signal;
    async function load(){
      if(page==='library'){
        const result=await loadAnalysis<AnalysisItem[]>(endpoint,signal,{action:'list'});
        if(!signal.aborted)setList(result);
      }
      if(page==='share'){
        const result=await loadAnalysis<Person[]>(endpoint,signal,{action:'people',...refOf(item!),search:term});
        if(!signal.aborted)setUsers(result);
      }
    }
    setError('');setPreview(undefined);setUsers(undefined);
    const timer=setTimeout(()=>load().catch(e=>{if(!signal.aborted)setError(explain(e))}),page==='share'&&term?280:0);
    return ()=>{clearTimeout(timer);controller.abort()};
  },[page,item,term,endpoint,loadAnalysis]);
  function go(action:Action,entry?:AnalysisItem){
    setItem(entry);setPage(action);setTerm('');setList(undefined);setError('');
  }
  async function submit(action:'open'|'save'|'grant'|'revoke'|'delete'|'chart',entry=item,user?:string){
    setSaving(true);setError('');
    const signal=new AbortController().signal;
    const title=name.trim();
    try{
      if(action==='save'){
        const settings={...view,config:{...view.config,page:1},chart:pivot?getPivotChart(pivot):undefined};
        const saved=await loadAnalysis<Ref>(endpoint,signal,{action,title,view:settings,version:meta.version,...(replace&&active?.mine?refOf(active):{})});
        select({...saved,title,mine:true,owner:'',mode:view.mode,updated:new Date().toISOString()});
        close(t('Analisis tersimpan.','Analysis saved.'));
      }else if(action==='chart'&&preview&&!organizationLoader){
        const current=await loadAnalysis<Meta>(url,signal);
        if(current.version!==meta.version)throw Error('ANALYZE_STALE');
        const saved=await loadAnalysis<{chart_id:string}>(chartApi,signal,{name:title,config:preview.config});
        if(!saved.chart_id)throw Error('CHART_SAVE');
        close(t('Tersimpan di Chart Library · ','Saved in Chart Library · ')+title);
      }else if(action==='open'){
        const saved=await loadAnalysis<AnalysisView>(endpoint,signal,{action,...refOf(entry!)});
        select(entry!,saved);close();
      }else if(action==='delete'){
        await loadAnalysis(endpoint,signal,{action,...refOf(entry!)});
        if(active?.id===entry!.id)select();
        go('library');
      }else if(user){
        setUsers(await loadAnalysis<Person[]>(endpoint,signal,{action,user,...refOf(entry!),search:term}));
      }
    }catch(e){setError(explain(e as Error))}finally{setSaving(false)}
  }
  const saveForm=page==='save'||page==='chart';
  const matches=list?.filter(i=>(i.title+' '+i.owner).toLowerCase().includes(term.toLowerCase().trim()));
  return <HealthFolder title={names[page]} className={'az-dialog az-dialog-'+page} en={t('id','en')==='en'} close={()=>{if(!saving)close()}}>
    <div className="az-body">
      <small>{dataset.dataset_name} · {view.mode==='sheet'?'Datasheet':'Pivot Table'}</small>
      {saveForm?<form onSubmit={e=>{e.preventDefault();if(!saving&&name.trim()&&(page==='save'||preview))void submit(page)}}>
        <label>{page==='save'?t('Nama analisis','Analysis name'):t('Nama chart','Chart name')}
          <input className="az-title" disabled={saving} required autoFocus value={name} maxLength={120} onChange={e=>setName(e.target.value)} placeholder={t('Contoh, Pendapatan per cabang','e.g. Revenue by branch')}/></label>
        {page==='save'?<>
          {active?.mine&&<label><select disabled={saving} value={replace?'replace':'copy'} onChange={e=>setReplace(e.target.value==='replace')}>
            <option value="replace">{t('Perbarui analisis ini','Update this analysis')}</option>
            <option value="copy">{t('Simpan sebagai salinan pribadi','Save as a private copy')}</option>
          </select></label>}
          <p><LockKeyhole size={15}/> {replace?t('Penerima yang sudah memiliki akses juga melihat perubahan ini.','Existing viewers will see these changes.'):
            t('Pribadi sampai Anda membagikannya.','Private until you share it.')}</p>
          <small>{pivot?t('Filter, jenis grafik, lebar tabel dan tampilan panel ikut disimpan. Analisis akan dibuka dengan data terbaru.','Filters, chart type, table width and panel visibility are saved. The analysis reopens with the latest data.'):
            t('Pengaturan dan filter disimpan. Saat dibuka, analisis menggunakan data terbaru dari halaman pertama.','Settings and filters are saved. Reopening uses the latest data from page one.')}</small>
        </>:<>
          {pivot&&<AnalysisChartEditor id={dataset.dataset_id} etl={isNativePipelineOutput(dataset)} config={view.config}
            liveChart={liveChart} measure={view.measure} {...{meta,pivot,copy,name,saving,preview,setPreview}}/>}
        </>}
        <footer><button type="button" disabled={saving} onClick={()=>close()}>{t('Batal','Cancel')}</button>
          <button className="az-confirm" disabled={!name.trim()||saving||(page==='chart'&&!preview)}>{saving?t('Menyimpan…','Saving…'):names[page]}</button></footer>
      </form>:page==='delete'?<>
        <h2>{item?.title}</h2><p>{t('Analisis akan dihapus untuk semua penerima. Dataset dan chart tetap tersedia.','Deletes this analysis for all viewers. Datasets and charts are kept.')}</p>
        <footer><button disabled={saving} onClick={()=>go('library')}>{t('Batal','Cancel')}</button><button disabled={saving} onClick={()=>submit('delete')}>{names.delete}</button></footer>
      </>:<>
        {page==='share'&&<><h2>{item?.title}</h2><p>{t('Hanya baca. Penerima harus sudah dapat membuka dataset ini. Izin dataset tidak berubah.','Read only. Recipients must already have access to this dataset. Dataset permissions are unchanged.')}</p></>}
        <input type="search" aria-label={t('Cari','Search')} disabled={saving} value={term} maxLength={100} onChange={e=>setTerm(e.target.value)}
          placeholder={page==='share'?t('Cari pengguna · minimal 2 karakter','Find users · at least 2 characters'):t('Cari nama analisis atau pemilik','Search analysis or owner')}/>
        {page==='library'?matches?matches.length?[true,false].map(mine=>matches.some(i=>i.mine===mine)&&<section key={String(mine)}>
          <h3>{mine?t('Milik saya','Mine'):t('Dibagikan kepada saya','Shared with me')}</h3>
          {matches.filter(i=>i.mine===mine).map(i=><div className="az-entry" key={i.id}>
            <button className="az-open" disabled={saving} onClick={()=>submit('open',i)}><b>{i.title}</b>
              <small>{i.mode==='pivot'?'Pivot Table':'Datasheet'} · {i.owner} · {new Date(i.updated).toLocaleDateString(t('id-ID','en-GB'))}</small></button>
            {mine&&<><button disabled={saving} onClick={()=>go('share',i)}><Share2 size={15}/>{t('Bagikan','Share')}</button>
              <button disabled={saving} aria-label={names.delete+' '+i.title} onClick={()=>go('delete',i)}><Trash2 size={15}/></button></>}
          </div>)}</section>):<p>{term?t('Tidak ditemukan.','No results.'):t('Belum ada analisis tersimpan. Gunakan Simpan di Analyze.','No saved analyses yet. Use Save in Analyze.')}</p>:!error&&'…':
          users?users.length?users.map(u=><div className="az-entry" key={u.id}><span>{u.name}</span>
            <button disabled={saving} onClick={()=>submit(u.shared?'revoke':'grant',item,u.id)}>{u.shared?t('Cabut akses','Revoke'):<><UserRoundPlus size={15}/>{t('Bagikan','Share')}</>}</button>
          </div>):<small>{term.length>=2?t('Pengguna tidak ditemukan.','No users found.'):t('Belum dibagikan.','Not shared yet.')}</small>:!error&&'…'}
        {page==='share'&&<footer><button disabled={saving} onClick={()=>go('library')}>{names.library}</button></footer>}
      </>}
      {error&&<p role="alert">{error}</p>}
    </div>
  </HealthFolder>;
}
