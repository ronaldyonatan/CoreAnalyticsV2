import type {RefObject} from 'react';
import PivotSplit from './PivotSplit';
import PivotChart,{type ChartControls} from './PivotChart';
import {ChevronDown} from 'lucide-react';
import {layout, type Config, type Pivot, type labels} from './datasetAnalysis';
import {contribution,difference,nextUnit,rankedRows,ratio,type Contribution,type Ranking} from './pivotAnalysis';

type Props={
  copy:ReturnType<typeof labels>;result:Pivot;config:Config;subtotals:boolean;totals:boolean;
  preferred:RefObject<number>;chart?:ChartControls;ranking:Ranking;measure:number;share:Contribution;
  openDetail:(row:number|null,column:number|null,label:string,axis?:'rows'|'columns')=>void;
};

export default function PivotTable({copy,result,config,subtotals,totals,ranking,measure,share,chart,preferred,openDetail}:Props){
  const {t,aggs,dimension,formatted}=copy;
  const {rows,columns}=layout(config);
  const {values}=config;
  const {comparison,cells}=result;
  const pct=new Intl.NumberFormat(t('id-ID','en-US'),{style:'percent',minimumFractionDigits:1,maximumFractionDigits:2});
  const shortDate=new Intl.DateTimeFormat(t('id-ID','en-GB'),{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
  const part=contribution(result,share);
  const comparisonLabel=config.compare&&({year:'YoY',quarter:'QoQ',month:'MoM'})[config.compare.unit];
  const valueLabel=(k:number)=>values[k].name?aggs[values[k].agg]+' · '+values[k].name:t('Jumlah baris','Row count');
  const format=(v:string|null,k:number)=>values[k].agg==='avg'&&v!=null&&Number.isFinite(Number(v))?formatted(Number(v).toFixed(2)):formatted(v);
  function axis(i:number,side:'rows'|'columns'){
    const isRow=side==='rows';
    const key=isRow?result.rowKeys[i]:result.columnKeys[i];
    const dims=isRow?rows:columns;
    const kind=key.length===dims.length?'detail':key.length?'subtotal':'total';
    const path=key.map((v,j)=>dimension(v,dims[j])).join(' / ');
    const label=key.length?(kind==='subtotal'?'Subtotal · '+path:path):'Grand total';
    const expandable=key.some((v,j)=>v!==null&&nextUnit(dims[j]));
    const clickable=expandable||key.some((v,j)=>v!==null&&dims[j].unit==='day');
    const heading=clickable?<button className="az-period-link" title={t('Telusuri ','Explore ')+label}
      onClick={()=>openDetail(isRow?i:null,isRow?null:i,label,expandable?side:undefined)}>
      {label}<ChevronDown size={14}/>
    </button>:label;
    return {i,kind,label,heading,visible:kind==='detail'||(kind==='subtotal'?subtotals:totals)};
  }
  const rr=rankedRows(result,ranking,measure).map(({index,rank})=>({...axis(index,'rows'),rank})).filter(r=>r.visible);
  const cc=result.columnKeys.map((_,i)=>axis(i,'columns')).filter(c=>c.visible);
  const restricted=ranking==='top'||ranking==='bottom';
  const additive=values.map(v=>v.agg==='sum'||v.agg==='count');
  const hints:string[]=[];
  if(ranking!=='none')hints.push([valueLabel(measure),comparison?t('periode terpilih','selected period'):t('total baris','row total'),
    rows.length>1?t('peringkat per kelompok','rank within group'):''].filter(Boolean).join(' · '));
  if(restricted)hints.push(t('10 peringkat teratas per tampilan, termasuk nilai seri. Total dan persentase memakai semua baris.','Includes ties at rank 10. Totals and shares include all rows.'));
  if(share!=='none'&&additive.includes(false))hints.push(t('Kontribusi hanya untuk jumlah dan hitung baris atau nilai.','Shares apply to sums and counts only.'));
  if(comparison)hints.push(t('Pertumbuhan tidak ditampilkan jika nilai awal kosong, nol, atau negatif.','Growth is omitted when the baseline is missing, zero or negative.'));
  if(!hints.length)hints.push(t('Hasil dari seluruh baris yang lolos filter. Tanda — berarti tidak ada nilai.','Based on all matching rows. A dash means no value.'));
  return <>
    {comparison&&<div className="az-window">
      <b>{comparisonLabel}{comparison.partial?' · '+t('Parsial','Partial'):''}</b>
      {comparison.windows.map(({start,end},i)=><span key={i}>{i?'→ ':''}{shortDate.format(new Date(start))} – {shortDate.format(new Date(end))}</span>)}
    </div>}
    <PivotSplit preferred={preferred} copy={copy}
      chart={chart&&<PivotChart {...chart} {...{copy,result,config,rr,cc,measure,share}}/>}>
      <table className="az-pivot" aria-label="Pivot Table">
        <thead><tr><th scope="col">{rows.map(d=>d.name).join(' / ')||t('Semua','All')}</th>
          {cc.map(c=>values.map((_,k)=><th key={c.i+'-'+k} className="az-num" data-kind={c.kind} scope="col">
            {columns.length>0&&c.heading}<small>{valueLabel(k)}</small>
          </th>))}
          {comparison&&values.map((_,k)=><th key={k} scope="col" className="az-num">{t('Selisih','Change')} · {comparisonLabel}<small>{valueLabel(k)}</small></th>)}
        </tr></thead>
        <tbody>{rr.map(r=><tr key={r.i} data-kind={r.kind}>
          <th scope="row" title={r.label}>{r.rank!=null&&<span className="az-position">#{r.rank}</span>}{r.heading}</th>
          {cc.map(c=>values.map((_,k)=>{
            const v=cells[r.i][c.i]?.[k]??null;
            const portion=share!=='none'&&additive[k]?part(r.i,c.i,k):null;
            const label=[r.label,columns.length?c.label:''].filter(Boolean).join(' · ');
            return <td className="az-num" data-kind={c.kind} key={c.i+'-'+k}>
              {v===null?'—':<button className="az-value" title={t('Lihat baris sumber','View source rows')+' · '+label+' · '+v}
                onClick={()=>openDetail(r.i,c.i,label)}>{format(v,k)}</button>}
              {portion!==null&&<small className="az-percent">{pct.format(portion)}</small>}
            </td>;
          }))}
          {comparison&&values.map((_,k)=>{
            const previous=cells[r.i][0]?.[k]??null;
            const current=cells[r.i][1]?.[k]??null;
            const delta=difference(current,previous);
            const growth=Number(previous)>0?ratio(delta,previous):null;
            return <td key={k} className="az-num az-change" title={delta??'—'}>
              {Number(delta)>0?'+':''}{format(delta,k)}
              <small data-trend={growth===null?'':Math.sign(growth)}>{growth===null?'—':(growth>0?'+':'')+pct.format(growth)}</small>
            </td>;
          })}
        </tr>)}</tbody>
      </table>
      {!rr.some(r=>r.kind==='detail')&&<div className="az-message">{t('Tidak ada nilai untuk diperingkat.','No values to rank.')}</div>}
    </PivotSplit>
    <div className="az-page"><small>{hints.join(' · ')}</small></div>
  </>;
}
