import { createContext, useContext, useEffect, useState } from 'react';
import { reports, type CompanyMode, type Report } from './companyPanels';
import type { PnLClosingInfo, PnLItem } from '../components/PanelDetailPNL';

export type Site={healthcareID:string;healthcareName:string};
export type Source={
  sites:Site[];
  loading:boolean;
  error:string|null;
  refresh:()=>Promise<boolean>;
  read:(mode:CompanyMode,site:string,signal:AbortSignal)=>Promise<Response>;
};
export const CompanySourceContext=createContext<Source|null>(null);
type Rows=Record<string,unknown>[];
type Batch={site:string; key:string; revision:number; data:Partial<Record<CompanyMode,Rows>>; errors:CompanyMode[]};

export function useCompanyReports(keys:Report[],site:string|null,revision:number) {
  const source=useContext(CompanySourceContext);
  const [batch,setBatch]=useState<Batch>();
  const key=[...new Set(keys.filter(k=>k!=='healthcare').flatMap(k=>reports[k].slice(1)))].sort().join(',');
  const read=source?.read;
  useEffect(()=>{
    if(!read || site===null || !key)return;
    const controller=new AbortController();
    let active=true;
    const timeout=window.setTimeout(()=>controller.abort(),45000);
    const modes=key.split(',') as CompanyMode[];
    const next:Batch={site,key,revision,data:{},errors:[]};
    void Promise.all(modes.map(async mode=>{
      try {
        const res=await read(mode,site,controller.signal);
        if(!res.ok)throw Error('BEAM');
        const body=await res.json();
        const rows=body?.data??body;
        if(!Array.isArray(rows) || rows.some(r=>!r || typeof r!=='object'))throw Error('Invalid report');
        next.data[mode]=rows;
      }catch{next.errors.push(mode);}
    })).then(()=>{
      window.clearTimeout(timeout);
      if(active)setBatch(next);
    });
    return ()=>{active=false;window.clearTimeout(timeout);controller.abort();};
  },[read,site,key,revision]);
  // Never display rows from the previous facility under a new heading.
  if(!read || !key || site===null || batch?.site!==site || batch.key!==key || batch.revision!==revision)return;
  return batch;
}
export type CompanyBatch=ReturnType<typeof useCompanyReports>;
export function pnlRows(batch:CompanyBatch){return batch?.data.pnl as unknown as PnLItem[]|undefined;}
export function closingInfo(batch:NonNullable<CompanyBatch>,title:string):PnLClosingInfo|PnLClosingInfo[]{
  const rows=batch.data.disclaimerPNL??[];
  if(!batch.site)return rows;
  const clean=(v:unknown)=>String(v??'').trim().replace(/^0+/,'');
  return rows.find(row=>{
    const code=clean(row.HealthcareID??row.healthcareID??row.healthcareid??row.HealthcareId);
    return code?code===clean(batch.site):String(row.HealthcareName??row.healthcarename??'').trim().toUpperCase()===title.trim().toUpperCase();
  })??{};
}
