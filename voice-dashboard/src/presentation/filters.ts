import type {ChartConfig,ChartFilter} from '../dataStudio/visualization/chartTypes';

export type Source = Pick<ChartConfig,'dataset_id'|'dataset_kind'>;
export type Filters = Source & {dateField:string;yearOnly:boolean;quarter?:number;branchField:string;year:string;branch:string};
export function sameSource(a:Source,b:Source) {
  return a.dataset_id===b.dataset_id && a.dataset_kind===b.dataset_kind;
}
export const quarterLabel=(n?:number)=>n?'Kuartal '+['I','II','III','IV'][n-1]:'Setahun';
export function priorQuarter(f:Filters):Filters{
  if(!f.quarter)throw Error('QUARTER_REQUIRED');
  return {...f,quarter:f.quarter===1?4:f.quarter-1,year:String(Number(f.year)-(f.quarter===1?1:0))};
}
export const caption=(f:Filters)=>[f.branchField&&(f.branch||'Semua cabang'),f.quarter&&'Q'+f.quarter,f.dateField&&(f.year||'Semua tahun')].filter(Boolean).join(' · ');
export const renderText=(text:string,f?:Filters)=>text.replace(/\{\{(tahun|cabang|kuartal|periode)\}\}/gi,(_,key:string)=>
  key.toLowerCase()==='kuartal'?quarterLabel(f?.quarter):
  key.toLowerCase()==='periode'?(f?.quarter?['Januari–Maret','April–Juni','Juli–September','Oktober–Desember'][f.quarter-1]+' ':'')+(f?.year||'Semua tahun'):
  key.toLowerCase()==='tahun' ? f?.year||'Semua tahun' : f?.branch||'Semua cabang');

export function selection(f:Filters):ChartFilter[]{
  const result:ChartFilter[]=[];
  if(f.year && f.dateField){
    if(f.yearOnly) result.push({column:f.dateField,operator:'eq',value:f.year});
    else {
      const start=f.quarter?(f.quarter-1)*3:0;
      const boundary=(m:number)=>m===12?(Number(f.year)+1)+'-01-01':f.year+'-'+String(m+1).padStart(2,'0')+'-01';
      result.push({column:f.dateField,operator:'gte',value:boundary(start)},
                  {column:f.dateField,operator:'lt',value:boundary(f.quarter?start+3:12)});
    }
  }
  if(f.branch && f.branchField)result.push({column:f.branchField,operator:'eq',value:f.branch});
  return result;
}

export function filteredChart(config:ChartConfig,f?:Filters):ChartConfig{
  if(!f||!sameSource(config,f))return config;
  const filters=[...(config.filters??[]),...selection(f)];
  if(filters.length>8)throw new Error('FILTER_LIMIT');
  // Calendar panels can pin a month. Keep the month in the selected year.
  const panel=config.panel;
  if(f.year&&panel?.type==='calendar_combo'&&panel.period&&config.dimension===f.dateField)
    return {...config,filters,panel:{...panel,period:f.quarter?'':f.year+panel.period.slice(4)}};
  return {...config,filters};
}
