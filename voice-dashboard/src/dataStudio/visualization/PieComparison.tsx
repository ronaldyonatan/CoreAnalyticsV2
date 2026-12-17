import {useState} from 'react';
import {Cell, Pie, PieChart, ResponsiveContainer} from 'recharts';
import type {ChartProperties, ChartResultRow} from './chartTypes';
import {pieCategoryColors} from './panelConfig';
import type {PieConfig} from './panelConfig';

type Props = { panel:PieConfig; rows:ChartResultRow[]; title:string; properties?:ChartProperties };
const percent=(n:number,total:number)=>Math.round(n/total*100)+'%';
const amount=(n:number)=>n.toLocaleString('id-ID',{maximumFractionDigits:2});

export function PieComparison({panel,rows,title,properties}:Props) {
  const [highlight,setHighlight]=useState<string|null>(null);
  const colors=pieCategoryColors(panel,rows);
  const totals=new Map<string,Map<string,number>>();
  for (const {dimension,series,value} of rows) {
    if (!series || value==null) continue;
    const values=totals.get(series) ?? new Map<string,number>();
    values.set(dimension,value);
    totals.set(series,values);
  }
  const categories=Array.from(colors,([name,color])=>({name,color}));
  const interactive=properties?.showTooltip!==false;
  const count=panel.metrics.length;
  const columns=count<=3 ? count : Math.ceil(count/2);
  const donut=panel.type==='donut';
  return <>
    <div className="cl-panel-head cl-pie-title dd-move-handle">
      {properties?.showTitle!==false && <strong>{title}</strong>}
    </div>
    <div className="cl-pie-grid" style={{'--pie-cols':columns} as React.CSSProperties}>
      {panel.metrics.map(({label},i)=>{
        const values=totals.get('m'+i);
        const data=categories.map(c=>({...c,value:values?.get(c.name) ?? 0}));
        const total=data.reduce((sum,d)=>sum+d.value,0);
        const negative=data.some(d=>d.value<0);
        const focused=interactive && data.find(d=>d.name===highlight);
        const active=focused || data.reduce((max,d)=>d.value>max.value?d:max,data[0]);
        return <div key={i} className="cl-pie-metric">
          <strong>{label}</strong>
          {negative || !total ? <span className="cl-pie-missing">{negative?'Nilai negatif':'No data'}</span> : <>
            <div className="cl-pie-plot" role="img" aria-label={label+' · '+data.map(d=>d.name+' '+amount(d.value)+' ('+percent(d.value,total)+')').join(', ')}>
              <ResponsiveContainer width="100%" height="100%">
                <PieChart margin={{top:0,left:0,right:0,bottom:0}}>
                  <Pie data={data} dataKey="value" nameKey="name" startAngle={90} endAngle={-270}
                    outerRadius="95%" innerRadius={donut?'80%':0} stroke="none" isAnimationActive={false}
                    onMouseEnter={(_,index)=>{if(interactive) setHighlight(data[index].name);}}
                    onMouseLeave={()=>setHighlight(null)}>
                    {data.map(d=><Cell key={d.name} fill={d.color} opacity={!focused || d.name===highlight?1:0.42}/>)}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              {donut && <b>{percent(active.value,total)}</b>}
            </div>
            <span className="cl-pie-name" style={{color:active.color}} title={active.name+' · '+amount(active.value)}>
              {active.name}{!donut && ' · '+percent(active.value,total)}{focused && <span> · {amount(active.value)}</span>}
            </span>
          </>}
        </div>;
      })}
    </div>
    {properties?.showLegend!==false && <div className="cl-pie-legend">
      {categories.map(({name,color})=><span key={name} style={{color}} tabIndex={interactive?0:undefined}
        onFocus={()=>setHighlight(name)} onBlur={()=>setHighlight(null)}
        onMouseEnter={()=>setHighlight(name)} onMouseLeave={()=>setHighlight(null)}>{name}</span>)}
    </div>}
  </>;
}
