import {Bar,BarChart,CartesianGrid,Cell,LabelList,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';
import {dashboardApi} from '../dataStudio/dashboardPersistence';
import {chartQuerySpec,type SavedChart,type ChartConfig,type ChartResult} from '../dataStudio/visualization/chartTypes';
import {filteredChart,priorQuarter,sameSource,type Filters} from './filters';
import type {ChartView} from './decks';

const format=(n:number,d=0)=>n.toLocaleString('id-ID',{minimumFractionDigits:d,maximumFractionDigits:d});
const money=(n:number)=>'Rp'+format(n/1e9,2)+' miliar';
const months=['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
const change=(now:number,before:number)=>before>0?(now===before?'tetap':(now>before?'naik ':'turun ')+format(Math.abs(now-before)/before*100,1)+'%'):'tanpa pembanding';
const query=(config:ChartConfig)=>dashboardApi<ChartResult>('/native-chart-query','POST',chartQuerySpec(config));

export type Exhibit={chart:SavedChart;data:ChartResult;prior?:ChartResult;view:ChartView;filters?:Filters};
export async function loadExhibit(chart:SavedChart,view:ChartView,filters?:Filters):Promise<Exhibit>{
  const c=chart.config;
  const scope=filters&&sameSource(c,filters)?filters:undefined;
  if(view==='original')return {chart,view,filters,data:await query(filteredChart(c,scope))};
  if(!scope)throw Error('SCOPE');
  if(view==='summary'||view==='trend'){
    if(!scope.quarter||scope.yearOnly||!scope.year)throw Error('PERIOD');
    const p=c.panel;
    if(p?.type!=='calendar_combo'||c.properties?.calendarGrain!=='month'||c.dimension!==scope.dateField||
      p.line.field!=='Amount'||p.bars[0].label!=='Adm-Qty'||p.bars[1].label!=='Sur-Qty')throw Error('MONTHLY');
    const data=await query(filteredChart(c,scope));
    const prior=view==='summary'?await query(filteredChart(c,priorQuarter(scope))).catch(()=>undefined):undefined;
    return {chart,view,filters:scope,data,prior};
  }
  if(c.aggregation!=='sum'||c.measure!=='Amount'||!c.dimension||c.series||c.panel)throw Error('AMOUNT');
  if(view==='branches'&&!scope.branchField)throw Error('SCOPE');
  const cfg=filteredChart(c,view==='branches'?{...scope,branch:''}:scope);
  const data=await query({...cfg,chart_type:'bar',dimension:view==='branches'?scope.branchField:cfg.dimension,sort:'value_desc',limit:250});
  return {chart,view,filters:scope,data};
}

function getMonths(result:ChartResult|undefined,f:Filters){
  if(!result||result.truncated||result.is_sample)return;
  const start=(f.quarter!-1)*3;
  const values=[start,start+1,start+2].map(i=>{
    const date=f.year+'-'+String(i+1).padStart(2,'0');
    const value=(series:string)=>result.rows.find(r=>r.dimension===date&&r.series===series)?.value??NaN;
    return {name:months[i],rev:value('line'),adm:value('bar0'),sur:value('bar1')};
  });
  return values.every(m=>[m.rev,m.adm,m.sur].every(Number.isFinite))?values:undefined;
}

export function Report({data,prior,view,filters:f}:Exhibit){
  if(!f||data.truncated||data.is_sample||!data.rows.length)return <div className="pd-status">Data lengkap untuk pilihan ini belum tersedia.</div>;
  if(view==='ranking'||view==='branches'){
    const rows=data.rows.map(r=>({name:r.dimension==='(NULL)'?'Tanpa kategori':r.dimension,value:r.value??0})).sort((a,b)=>b.value-a.value);
    const total=rows.reduce((n,r)=>n+r.value,0);
    const selected=view==='branches'&&f.branch?rows.findIndex(r=>r.name===f.branch):0;
    const focus=rows[selected];
    const top=rows.slice(0,selected>=6?5:6);
    if(selected>=6)top.push(focus);
    const statement=focus&&total>0?focus.name+' menyumbang '+format(focus.value/total*100,1)+'% dari total '+money(total)+'.':
      !focus?'Cabang ini tidak memiliki transaksi dalam periode tersebut.':'Total nilai transaksi '+money(total)+'.';
    const groups=view==='branches'?'fasilitas':'kategori';
    return <div className="pd-report">
      <p>{statement}</p>
      <div className="pd-ranks">{top.map((r,i)=><div className="pd-rank" key={r.name}>
        <span>{(i===5&&selected>=6?selected:i)+1}.</span>
        <span title={r.name}>{r.name}</span>
        <div><i style={{width:(rows[0].value>0?Math.max(0,r.value)/rows[0].value*100:0)+'%',background:r===focus?'#68edd1':'#65bff7'}}/></div>
        <b>{format(r.value/1e9,2)}</b>
      </div>)}</div>
      <div className="pd-note">Nilai dalam Rp miliar. {top.length<rows.length?(selected>=6?'Lima teratas dan cabang pilihan':'Enam teratas')+' dari '+rows.length+' '+groups+'. Persentase memakai seluruh '+groups+'.':''}</div>
    </div>;
  }
  const current=getMonths(data,f);
  if(!current)return <div className="pd-status">Data tiga bulan belum lengkap untuk cabang ini.</div>;
  const [first,,last]=current;
  const total=(a:typeof current)=>a.reduce((v,r)=>({rev:v.rev+r.rev,adm:v.adm+r.adm,sur:v.sur+r.sur}),{rev:0,adm:0,sur:0});
  const now=total(current);
  const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Jakarta'});
  const finished=today.slice(0,7)>f.year+'-'+String(f.quarter!*3).padStart(2,'0');
  const before=getMonths(prior,priorQuarter(f));
  const base=before&&finished?total(before):undefined;
  if(view==='summary'){
    const old=priorQuarter(f);
    const val=(n:typeof now,k:keyof typeof now)=>k==='rev'?money(n[k]):format(n[k]);
    return <div className="pd-report">
      <p>{base?'Nilai transaksi '+change(now.rev,base.rev)+' dibandingkan kuartal sebelumnya.':
          'Total nilai transaksi mencapai '+money(now.rev)+'.'}</p>
      <table><thead><tr><th>Indikator</th><th>Q{old.quarter} {old.year}</th><th>Q{f.quarter} {f.year}</th><th>Perubahan</th></tr></thead>
        <tbody>{(['rev','adm','sur'] as const).map((k,i)=><tr key={k}><td>{['Nilai transaksi','Admisi','Operasi'][i]}</td>
          <td>{base?val(base,k):'—'}</td><td>{val(now,k)}</td><td>{base?change(now[k],base[k]):'—'}</td></tr>)}</tbody></table>
      <div className="pd-note">{!finished?'Kuartal masih berjalan. Perbandingan menunggu akhir periode.':!base?'Data pembanding tiga bulan belum lengkap.':
        'Admisi dan operasi mengikuti kuantitas transaksi masing-masing akun. Satu pasien bisa tercatat beberapa kali.'}</div>
    </div>;
  }
  return <div className="pd-report">
    <p>{finished&&first.rev>0?'Dari '+first.name+' ke '+last.name+', nilai transaksi '+change(last.rev,first.rev)+'.':'Nilai transaksi per bulan'}</p>
    <div className="pd-months"><div>
      <ResponsiveContainer width="100%" height="100%"><BarChart data={current} margin={{top:38,right:12,bottom:8,left:8}}>
        <CartesianGrid vertical={false} stroke="#38607a" strokeDasharray="3 6"/>
        <XAxis dataKey="name" tick={{fontSize:20,fill:'#e9f6ff'}} tickMargin={8} axisLine={false} tickLine={false}/>
        <YAxis hide/><Tooltip formatter={v=>[money(Number(v)),'Nilai transaksi']} contentStyle={{background:'#091d34'}} cursor={{fill:'#ffffff08'}}/>
        <Bar dataKey="rev" maxBarSize={128} radius={[6,6,0,0]} isAnimationActive={false}>
          {current.map(r=><Cell key={r.name} fill={r===last?'#68edd1':'#65bff7'}/>)}
          <LabelList dataKey="rev" position="top" fill="white" fontSize={22} formatter={(v:unknown)=>format(Number(v)/1e9,2)}/>
        </Bar>
      </BarChart></ResponsiveContainer>
    </div><table><thead><tr><th>Bulan</th><th>Admisi</th><th>Operasi</th></tr></thead><tbody>
      {current.map(m=><tr key={m.name}><td>{m.name}</td><td>{format(m.adm)}</td><td>{format(m.sur)}</td></tr>)}</tbody></table></div>
    <div className="pd-note">Nilai transaksi dalam Rp miliar. {!finished?'Kuartal masih berjalan.':'Perubahan antarbulan tidak memperhitungkan jumlah hari operasional.'}</div>
  </div>;
}
