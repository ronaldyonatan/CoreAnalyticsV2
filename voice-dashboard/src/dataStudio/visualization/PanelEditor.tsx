import type { PanelConfig } from './panelConfig';
import { blankPieMetric, numericType } from './panelConfig';

export function PanelEditor({panel:p, columns, issue, change, monthly}:{
  monthly?:boolean;
  panel:PanelConfig; columns:{name:string;type:string}[]; issue:string; change:(p:PanelConfig)=>void;
}) {
  const field = (label:string, value:string, set:(v:string)=>void, numeric=false, optional=false) => {
    const names = columns.filter(c=>!numeric || numericType(c.type)).map(c=>c.name);
    return <label onDragOver={e=>e.preventDefault()} onDrop={e=>{
      e.preventDefault();
      const name=e.dataTransfer.getData('text/plain');
      if(names.includes(name)) set(name);
    }}>{label}<select value={value} onChange={e=>set(e.target.value)}>
      <option value="">{optional?'Tanpa kolom':'Pilih atau seret kolom'}</option>
      {names.map(name=><option key={name}>{name}</option>)}
    </select></label>;
  };
  const text = (label:string,value:string,set:(s:string)=>void,placeholder='',max=128) =>
    <label>{label}<input value={value} placeholder={placeholder} maxLength={max} onChange={e=>set(e.target.value)}/></label>;
  const color = (label:string,value:string,set:(s:string)=>void) =>
    <input type="color" aria-label={label} value={value} onChange={e=>set(e.target.value)}/>;
  return <div className={`cl-panel-editor${p.type === 'pie' || p.type === 'donut' ? ' is-metric-comparison' : ''}`}>
    {issue && <small role="status">{issue}</small>}
    {p.type==='calendar_combo' ? <>
      <label>Bulan awal<input type="month" min="1000-01" max="9999-12" value={p.period} onChange={e=>change({...p,period:e.target.value})}/></label>
      <small>{monthly?'Tahun mengikuti bulan pilihan di dashboard. Arahkan kursor ke grafik untuk melihat total garis sejak Januari (YTD).':'Kosongkan untuk bulan terakhir yang berisi data. Filter bulan di dashboard menentukan periode tampilan.'}</small>
      {p.bars.map((b,i)=>{
        const patch=(value:Partial<typeof b>)=>change({...p,bars:p.bars.map((m,j)=>i===j?{...m,...value}:m)});
        return <details open key={i}><summary>Batang {i+1} · SUM</summary>
          <div>{text('Label',b.label,label=>patch({label}))}{color('Warna batang '+(i+1),b.color,color=>patch({color}))}</div>
          {field('Nilai',b.field,field=>patch({field}),true)}
          {field('Kolom kondisi',b.match,match=>patch({match,values:match?b.values:''}),false,true)}
          {b.match && text('Nilai yang termasuk',b.values,values=>patch({values}),'Pisahkan dengan koma',512)}
        </details>;
      })}
      <details open><summary>Garis · SUM</summary>
        <div>{text('Label',p.line.label,label=>change({...p,line:{...p.line,label}}))}
          {color('Warna garis',p.line.color,color=>change({...p,line:{...p.line,color}}))}</div>
        {field('Nilai',p.line.field,field=>change({...p,line:{...p.line,field}}),true)}
        <div><label>Pembagi<input type="number" min={1} max={1e9} value={p.divisor} onChange={e=>change({...p,divisor:Number(e.target.value)})}/></label>
          {text('Satuan',p.unit,unit=>change({...p,unit}))}</div>
        {!monthly && <>{text('Label rata-rata',p.summary,summary=>change({...p,summary}),'Kosong untuk sembunyikan')}
        <small>Rata-rata garis per hari dengan transaksi, sejak awal tahun dan selama bulan terpilih.</small></>}
      </details>
    </> : p.type==='profile_mix' ? <>
      {field('Identitas unik',p.key,key=>change({...p,key}))}
      {field('Lingkup identitas',p.scope,scope=>change({...p,scope}),false,true)}
      <small>Hitung kombinasi unik identitas, lingkup, nilai distribusi dan kedua kolom tab.</small>
      {text('Batas bawah tiga rentang',p.breaks,breaks=>change({...p,breaks}),'25,45,66')}
      {text('Judul distribusi',p.distribution,distribution=>change({...p,distribution}))}
      <div>{text('Subjudul',p.subtitle,subtitle=>change({...p,subtitle}))}{text('Satuan',p.unit,unit=>change({...p,unit}))}</div>
      {p.groups.map((g,i)=>{
        const patch=(value:Partial<typeof g>)=>change({...p,groups:p.groups.map((m,j)=>i===j?{...m,...value}:m)});
        return <details key={i} open><summary>Tab {i+1}</summary>
          {text('Judul tab',g.label,label=>patch({label}))}
          {field('Kolom kategori',g.field,field=>patch({field}))}
          <div>{text('Label A',g.first,first=>patch({first}))}{text('Singkat',g.shortA,shortA=>patch({shortA}))}{color('Warna A',g.colorA,colorA=>patch({colorA}))}</div>
          {text('Nilai A',g.values,values=>patch({values}),'Pisahkan dengan koma',512)}
          <div>{text('Label B',g.second,second=>patch({second}))}{text('Singkat',g.shortB,shortB=>patch({shortB}))}{color('Warna B',g.colorB,colorB=>patch({colorB}))}</div>
          {text('Nilai B',g.other,other=>patch({other}),'Kosong untuk semua sisanya',512)}
        </details>;
      })}
    </> : <>
      <strong>Metrik bersama · {p.metrics.length}/8</strong>
      <small>Semua metrik menggunakan kategori dan legenda yang sama. Persentase dihitung per metrik.</small>
      {p.metrics.map((m,i)=>{
        const patch=(value:Partial<typeof m>)=>change({...p,metrics:p.metrics.map((item,j)=>j===i?{...item,...value}:item)});
        return <details className="cl-metric-card" open key={i}>
          <summary>{i+1} · {m.label}</summary>
          {text('Judul metrik',m.label,label=>patch({label}))}
          <label>Perhitungan<select value={m.aggregate} onChange={e=>patch({aggregate:e.target.value as typeof m.aggregate,field:'',scope:''})}>
            <option value="count">Jumlah baris</option>
            <option value="distinct">Hitung unik</option>
            <option value="sum">Jumlah nilai</option>
          </select></label>
          {m.aggregate!=='count' && field(m.aggregate==='sum'?'Nilai':'Identitas unik',m.field,field=>patch({field}),m.aggregate==='sum')}
          {m.aggregate==='distinct' && field('Lingkup identitas',m.scope,scope=>patch({scope}),false,true)}
          {field('Filter metrik',m.match,match=>patch({match,values:''}),false,true)}
          {m.match && text('Nilai filter',m.values,values=>patch({values}),'Pisahkan dengan koma',512)}
          {p.metrics.length>1 && <button type="button" onClick={()=>change({...p,metrics:p.metrics.filter((_,j)=>j!==i)})}>Hapus metrik</button>}
        </details>;
      })}
      {p.metrics.length<8 && <button type="button" onClick={()=>{
        let index=p.metrics.length;
        while(p.metrics.some(m=>m.label===blankPieMetric(index).label)) index++;
        change({...p,metrics:[...p.metrics,blankPieMetric(index)]});
      }}>+ Tambah metrik</button>}
      <strong>Warna kategori</strong>
      <small>Gunakan nama kategori persis seperti pada data. Kategori lain mendapat warna otomatis.</small>
      {p.colors.map((item,i)=>{
        const patch=(value:Partial<typeof item>)=>change({...p,colors:p.colors.map((c,j)=>i===j?{...c,...value}:c)});
        return <div key={i}>{text('Kategori', item.label,label=>patch({label}))}
          {color('Warna '+item.label,item.color,color=>patch({color}))}
          <button type="button" aria-label={'Hapus warna '+item.label} onClick={()=>change({...p,colors:p.colors.filter((_,j)=>i!==j)})}>×</button>
        </div>;
      })}
      {p.colors.length<32 && <button type="button" onClick={()=>change({...p,colors:[...p.colors,{label:'',color:'#38bdf8'}]})}>+ Tambah warna</button>}
    </>}
  </div>;
}
