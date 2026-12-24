import type { PanelConfig } from './panelConfig';
import { profileColors, blankPieMetric, numericType } from './panelConfig';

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
      <strong>Periode Preview · Otomatis</strong>
      <small>{monthly?'Tahun':'Bulan'} terbaru yang memiliki data setelah filter grafik diterapkan.</small>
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
      <small>Hitung kombinasi unik identitas, lingkup, nilai distribusi dan kategori tab aktif (dua tab klasik menghitung kedua kolom).</small>
      {text('Batas bawah tiga rentang',p.breaks,breaks=>change({...p,breaks}),'25,45,66')}
      {text('Judul distribusi',p.distribution,distribution=>change({...p,distribution}))}
      <div>{text('Subjudul',p.subtitle,subtitle=>change({...p,subtitle}))}{text('Satuan',p.unit,unit=>change({...p,unit}))}</div>
      {p.groups.map((g,i)=>{
        const replace=(next:typeof g)=>change({...p,groups:p.groups.map((m,j)=>i===j?next:m)});
        const move=(from:number,to:number)=>{
          if(!Number.isInteger(from)||from<0||from>=p.groups.length||to<0||to>=p.groups.length||from===to)return;
          const groups=p.groups.slice();
          groups.splice(to,0,...groups.splice(from,1));
          change({...p,groups});
        };
        const mode='values' in g?'classic':'top' in g?'auto':'custom';
        const blank=(j:number)=>({label:'',values:'',color:profileColors[j]});
        const patch=(value:Partial<typeof g>)=>replace({...g,...value} as typeof g);
        return <details key={i} open onDragOver={e=>e.preventDefault()} onDrop={e=>{
          const id=e.dataTransfer.getData('application/x-profile-tab');
          if(id){e.preventDefault();move(Number(id),i);}
        }}><summary draggable onDragStart={e=>e.dataTransfer.setData('application/x-profile-tab',String(i))}>⠿ Tab {i+1} · {g.label}</summary>
          <div>
            <button type="button" disabled={!i} onClick={()=>move(i,i-1)}>↑ Naik</button>
            <button type="button" disabled={i===p.groups.length-1} onClick={()=>move(i,i+1)}>↓ Turun</button>
            <button type="button" disabled={p.groups.length===1} onClick={()=>change({...p,groups:p.groups.filter((_,j)=>i!==j)})}>Hapus tab</button>
          </div>
          {text('Judul tab',g.label,label=>patch({label}))}
          {field('Kolom kategori',g.field,field=>patch({field}))}
          <label>Kategori<select value={mode} onChange={e=>{
            const base={field:g.field,label:g.label};
            replace(e.target.value==='auto'?{...base,top:8}:{...base,categories:'values' in g?
              [{label:g.first,values:g.values,color:g.colorA},{label:g.second,values:g.other,color:g.colorB}]:[blank(0),blank(1)]});
          }}>
            {mode==='classic'&&<option value="classic">Dua kategori A/B</option>}
            <option value="auto">Otomatis · Top N + Lainnya</option><option value="custom">Kustom</option>
          </select></label>
          {'top' in g?<label>Jumlah kategori utama<select value={g.top} onChange={e=>replace({...g,top:Number(e.target.value)})}>
            {profileColors.map((_,j)=><option key={j}>{j+1}</option>)}</select></label>:
          'categories' in g?<>
            {g.categories.map((c,j)=>{
              const update=(v:Partial<typeof c>)=>replace({...g,categories:g.categories.map((item,k)=>k===j?{...item,...v}:item)});
              return <div key={j}>{text('Label '+(j+1),c.label,label=>update({label}))}
                {text('Nilai',c.values,values=>update({values}),'Pisahkan dengan koma',512)}
                {color('Warna '+(j+1),c.color,color=>update({color}))}
                <button type="button" disabled={g.categories.length===1} onClick={()=>replace({...g,categories:g.categories.filter((_,k)=>j!==k)})}>Hapus</button></div>;
            })}
            <small>Nilai di luar kategori tidak dihitung.</small>
            <button type="button" disabled={g.categories.length>=8} onClick={()=>replace({...g,categories:[...g.categories,blank(g.categories.length)]})}>+ Tambah kategori</button>
          </>:<>
          <div>{text('Label A',g.first,first=>patch({first}))}{text('Singkat',g.shortA,shortA=>patch({shortA}))}{color('Warna A',g.colorA,colorA=>patch({colorA}))}</div>
          {text('Nilai A',g.values,values=>patch({values}),'Pisahkan dengan koma',512)}
          <div>{text('Label B',g.second,second=>patch({second}))}{text('Singkat',g.shortB,shortB=>patch({shortB}))}{color('Warna B',g.colorB,colorB=>patch({colorB}))}</div>
          {text('Nilai B',g.other,other=>patch({other}),'Kosong untuk semua sisanya',512)}
          </>}
        </details>;
      })}
      <button type="button" disabled={p.groups.length>=6} onClick={()=>change({...p,groups:[...p.groups,{field:'',label:'Tab '+(p.groups.length+1),top:8}]})}>+ Tambah tab · {p.groups.length}/6</button>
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
