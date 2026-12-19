import {briefingDataEnabled} from './briefingData.ts';
import type {CatalogDataset} from '../../dataStudio/datasetCatalog';
import type {ChartResult} from '../../dataStudio/visualization/chartTypes';

// Same revenue accounts as Daily Tracking / revenueSentra. Keep SMILE out
// of this narrower measure. Both periods come from one authorized snapshot.
export const lasikAccount="ChartOfAccountCode IN ('4.01.01.01.01','4.01.01.01.02') AND UPPER(TRIM(Sentra)) IN ('LASIK','XTRA LASIK')";
export function branchRevenueSpec(id:string,end:string){
  if(!/^20\d\d-(03-31|06-30|09-30|12-31)$/.test(end)||end<'2026-09-30')throw Error('period');
  const date='CAST(TransactionDate AS DATE)';
  return {
    dataset_id:id,dataset_kind:'STORED',chart_type:'column',aggregation:'sum',
    dimension:'FasilitasJEC',series:'PeriodeJEC',measure:'Amount',sort:'dimension_asc',limit:250,
    custom_columns:[
      {name:'FasilitasJEC',type:'text',sql:"CONCAT(HealthcareID, ' · ', HealthcareName)"},
      {name:'PeriodeJEC',type:'text',sql:
        "CASE WHEN "+date+" BETWEEN DATE '2025-01-01' AND DATE '2025-12-31' THEN 'annual' "+
        "WHEN "+date+" BETWEEN DATE '"+end.slice(0,4)+"-01-01' AND DATE '"+end+"' THEN 'latest' ELSE 'skip' END"},
      {name:'KategoriJEC',type:'text',sql:
        "CASE WHEN "+lasikAccount+" THEN 'LASIK' ELSE 'other' END"},
    ],
    filters:[{column:'KategoriJEC',operator:'eq',value:'LASIK'},{column:'PeriodeJEC',operator:'neq',value:'skip'}],
  };
}
export type BranchTotals={name:string;annual?:number;latest?:number};
export function readBranchTotals(data:ChartResult){
  if(data?.source_kind!=='PARQUET'||data.truncated!==false||data.is_sample!==false||!Array.isArray(data.rows))throw Error('incomplete');
  const totals=new Map<string,BranchTotals>();
  for(const {dimension,series,value} of data.rows){
    if((series!=='annual'&&series!=='latest')||!dimension?.trim()||value===null||!Number.isFinite(value))throw Error('invalid');
    const row:BranchTotals=totals.get(dimension)??{name:dimension};
    if(row[series]!==undefined)throw Error('duplicate');
    row[series]=value;
    totals.set(dimension,row);
  }
  return [...totals.values()];
}
export async function dailyTrackingQuery(specFor:(id:string)=>object,signal:AbortSignal):Promise<ChartResult>{
  if(!briefingDataEnabled())throw Error('disabled');
  async function request(path:string,spec?:object){
    const token=document.cookie.split('; ').find(item=>item.startsWith('core_csrf='))?.slice(10);
    const response=await fetch('/voice-api/api/studio/'+path,{
      credentials:'same-origin',cache:'no-store',signal,redirect:'error',
      ...(spec?{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':decodeURIComponent(token??'')},
        body:JSON.stringify(spec)}:{}),
    });
    if(response.status===401||response.status===403)throw Error('access');
    const result=await response.json();
    if(!response.ok||result?.success!==true)throw Error('unavailable');
    return result.data;
  }
  const catalog:CatalogDataset[]=await request('native-connections/stored-datasets');
  const matches=catalog.filter(d=>d.origin_type==='NATIVE_STORED' && !d.archived && d.storage_status==='READY'
    && d.dataset_name.toLowerCase().replace(/\s/g,'')==='dailytrackingquery');
  if(matches.length!==1)throw Error('dataset');
  return request('native-chart-query',specFor(matches[0].dataset_id));
}
export async function loadBranchTotals(end:string,signal:AbortSignal){
  return readBranchTotals(await dailyTrackingQuery(id=>branchRevenueSpec(id,end),signal));
}
