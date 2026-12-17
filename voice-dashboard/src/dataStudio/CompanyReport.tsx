import { useContext, useState } from 'react';
import Panel1Revenue from '../components/Panel1Revenue';
import PanelExsumRevenue from '../components/PanelExsumRevenue';
import PanelExsumMaterial from '../components/PanelExsumMaterial';
import PanelExsumDoctorFee from '../components/PanelExsumDoctorFee';
import PanelDetailPNL from '../components/PanelDetailPNL';
import { DashboardExpandButton } from '../design-system';
import { closingInfo, CompanySourceContext, pnlRows, useCompanyReports, type CompanyBatch } from './companySource';
import { reports, type Report } from './companyPanels';
import type { Selection } from './dashboardInteractions';

export type RevenueMode='BAR'|'RADIANT';
type Props={
  report:Report; batch:CompanyBatch; mode:RevenueMode; changeMode:(mode:RevenueMode)=>void;
  full?:boolean; expand?:()=>void; compare?:boolean; right?:boolean; peer?:CompanyBatch;
};

export function CompanyReport({report,batch,mode,changeMode,full=false,expand,compare=false,right=false,peer}:Props){
  const source=useContext(CompanySourceContext);
  if(!source)return <p role="alert">Akses Company Performance diperlukan.</p>;
  if(!batch)return <div className="dd-chart-loading" role="status"><span className="dd-loading-spinner"/>Memuat {reports[report][0]}…</div>;
  const missing=batch.errors.filter(error=>reports[report].some(key=>key===error));
  if(missing.length)return <p className="dd-error" role="alert">{reports[report][0]} gagal dimuat dari BEAM ({missing.join(', ')}). Coba muat ulang.</p>;
  const data=batch.data;
  // The shared panels have demo defaults for empty input. Keep those out of financial reports.
  if(report!=='healthcare' && !data[reports[report][1]]?.length)
    return <p role="status">{reports[report][0]} · Tidak ada data untuk fasilitas ini.</p>;
  if(report==='revenue' && !data.revsentra?.length)
    return <p role="status">Revenue Summary · Data Sentra tidak tersedia untuk fasilitas ini.</p>;
  const props={animateChart:true,isMaximized:full};
  if(report==='pnl'){
    const title=source.sites.find(s=>s.healthcareID===batch.site)?.healthcareName || batch.site || 'ALL HEALTHCARE NODES';
    return <PanelDetailPNL {...props} pnlData={pnlRows(batch)??[]} isCompareMode={compare} isLeftSide={!right}
      peerPnLData={compare?pnlRows(peer):undefined} currentSiteName={title} closingInfo={closingInfo(batch,title)} onToggleMaximize={expand}/>;
  }
  return <>
    {expand && !full && <DashboardExpandButton size="md" onClick={expand} label={'Perbesar '+reports[report][0]} className="absolute top-2 right-2 z-[60]"/>}
    {report==='quarterly' && <Panel1Revenue {...props} trenPendapatan={data.TrenPendapatan} panel1Mode={mode} setPanel1Mode={changeMode}/>}
    {report==='revenue' && <PanelExsumRevenue {...props} exsumData={data.exumrev} sentraData={data.revsentra}/>}
    {report==='material' && <PanelExsumMaterial {...props} exsumData={data.exummaterial}/>}
    {report==='doctor' && <PanelExsumDoctorFee {...props} exsumData={data.exumdoctor}/>}
  </>;
}

// Individual cards also work on a mixed canvas, in an HTML slot or with the
// standard presentation toolbar. Only request the data required by that card.
export function ReportCard({report,id,site,select,revision}:{
  report:Report;id:string;site:string;select?:(id:string,value:Selection|null)=>void;revision:number;
}){
  const source=useContext(CompanySourceContext);
  const [mode,setMode]=useState<RevenueMode>('BAR');
  const batch=useCompanyReports([report],site,revision);
  if(!source)return <p role="alert">Akses Company Performance diperlukan.</p>;
  if(report==='healthcare')return <div className="company-theme-root dd-company-filter"><select aria-label="Healthcare" value={site} onChange={e=>select?.(id,e.target.value?{sourceCardId:id,value:e.target.value}:null)}>
    <option value="">Semua fasilitas</option>{source.sites.map(s=><option key={s.healthcareID} value={s.healthcareID}>{s.healthcareName}</option>)}</select></div>;
  return <div className="company-theme-root dd-company-card">
    <CompanyReport report={report} batch={batch} mode={mode} changeMode={setMode}/>
  </div>;
}
