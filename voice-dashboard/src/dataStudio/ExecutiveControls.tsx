import {defaults,invalid,parts,section,template,type Layout,type Part,type Rules} from './executiveModel'
import type {ChartConfig} from './visualization/chartTypes'
import './executive-kpi.css'

export function Composer({value:v,change,metrics=[],designer=false}:{designer?:boolean;value:Layout;change:(l:Layout)=>void;metrics?:string[]}){
 const patch=(p:Partial<Layout>)=>change({...v,...p})
 return <div className="ek-form">
 <strong>Section Container · 12 kolom</strong>
 <select aria-label="Template" value="" onChange={e=>{const key=e.target.value; if(key)change(key==='summary'?template():{...v,sections:[section(key as Part)],filter:false,heading:''})}}>
 <option value="">Terapkan template…</option><option value="summary">Executive Summary</option>{Object.entries(parts).map(([k,label])=><option key={k} value={k}>{label}</option>)}</select>
 <label>Judul<input maxLength={120} value={v.heading} onChange={e=>patch({heading:e.target.value})}/></label>
 {v.sections.map((s,i)=>{
 const set=(p:Partial<typeof s>)=>patch({sections:v.sections.map((x,j)=>j===i?{...s,...p}:x)})
 const move=(j:number)=>{const a=v.sections.slice();a.splice(i,1);a.splice(j,0,s);patch({sections:a})}
 return <details key={i} ><summary>{i+1} · {parts[s.kind]} · {s.width}/12</summary>
 <label>Judul bagian<input maxLength={120} value={s.title} onChange={e=>set({title:e.target.value})}/></label>
 {s.kind==='single'&&<label>Nama KPI (kosong = pertama)<input maxLength={256} list="ek-metrics" value={s.metric} onChange={e=>set({metric:e.target.value})}/></label>}
 <label>Lebar<select value={s.width} onChange={e=>set({width:+e.target.value})}>{[3,4,6,8,9,12].map(x=><option key={x}>{x}</option>)}</select></label>
 <label><input type="checkbox" checked={s.fold} onChange={()=>set({fold:!s.fold})}/>Bisa dilipat</label>
 <div><button type="button" disabled={!i} onClick={()=>move(i-1)}>↑ Naik</button> <button type="button" disabled={i===v.sections.length-1} onClick={()=>move(i+1)}>↓ Turun</button> <button type="button" disabled={v.sections.length===1} onClick={()=>patch({sections:v.sections.filter((_,j)=>j!==i)})}>Hapus</button></div></details>})}
 <datalist id="ek-metrics">{metrics.map(m=><option key={m}>{m}</option>)}</datalist>
 <select aria-label="Tambah komponen" disabled={v.sections.length>=24} value="" onChange={e=>{if(e.target.value)patch({sections:[...v.sections,section(e.target.value as Part)]})}}><option value="">＋ Tambah bagian KPI</option>{Object.entries(parts).map(([k,label])=><option key={k} value={k}>{label}</option>)}</select>
 {v.sections.some(s=>s.kind==="cards")&&<label>Kolom repeater<select value={v.columns} onChange={e=>patch({columns:+e.target.value})}>{[0,1,2,3,4,5,6].map(n=><option key={n} value={n}>{n||'Auto'}</option>)}</select></label>}
 {([['filter','Filter unit'],['sky','Latar cosmic bersama'],['transparent','Latar transparan'],['icons','Ikon KPI'],['bars','Grafik batang']] as const).filter(([k])=>{
   if(k==='sky'||k==='transparent')return !designer
   if(k==='icons'||k==='bars')return v.sections.some(s=>s.kind==='cards'||s.kind==='single')
   return true
 }).map(([k,l])=><label key={k}><input type="checkbox" checked={v[k]} onChange={()=>patch({[k]:!v[k]})}/>{l}</label>)}
 </div>
}

export function RulesEditor({config,columns,change,metrics}:{config:ChartConfig;columns:{name:string}[];change:(c:ChartConfig)=>void;metrics:string[]}){
 const r=config.properties?.intelligence
 const update=(p:Partial<Rules>|null)=>change({...config,limit:p&&!r?250:config.limit,properties:{...config.properties!,intelligence:p?{...(r??defaults()),...p}:undefined}})
 return <div className="ek-form">
 <label><input type="checkbox" checked={!!r} onChange={()=>update(r?null:{})}/> Executive &amp; Intelligence · KPI Rules</label>
 {r&&<>
 {(['dimension','series','measure'] as const).map((k,i)=><label key={k}>{['Unit','Nama KPI','Skor / aktual'][i]}<select value={config[k]} onChange={e=>change({...config,[k]:e.target.value,aggregation:config.aggregation==='count'?'max':config.aggregation})}><option value="">Pilih kolom</option>{columns.map(c=><option key={c.name}>{c.name}</option>)}</select></label>)}
 <small>Gunakan satu hasil per unit dan KPI. Periksa agregasi pada Measure. Maksimal 250 kombinasi lengkap.</small>
 <label>Nama unit<input value={r.unit} maxLength={60} onChange={e=>update({unit:e.target.value})}/></label>
 <label>Metode<select value={r.mode} onChange={e=>update({mode:e.target.value as Rules['mode']})}><option value="score">Skor dataset 1–5</option><option value="threshold">Batas aktual</option><option value="target">Aktual / target (%)</option></select></label>
 {r.mode==='score'&&config.dataset_kind==='PARQUET'&&<details><summary>Pemetaan rincian · opsional</summary>
 <small>Untuk draf dengan izin Analyze. Satu baris per unit dan KPI. Isi arah LOWER untuk indikator yang semakin rendah semakin baik.</small>
 {['Aktual','Baseline',...r.labels.slice(1),'Arah (LOWER / HIGHER)','Capaian'].map((l,i)=><label key={i}>{l}<select value={r.detail[i]} onChange={e=>update({detail:r.detail.map((x,j)=>i===j?e.target.value:x)})}><option value="">—</option>{columns.map(c=><option key={c.name}>{c.name}</option>)}</select></label>)}
 <select aria-label="Format aktual" value={r.format} onChange={e=>update({format:e.target.value as Rules['format']})}><option value="number">Angka</option><option value="percent">Persen (1 = 100%)</option></select>
 </details>}
 {r.mode!=='score'&&<>
 {r.mode==='target'&&<label>Target<input type="number" value={r.target} onChange={e=>update({target:+e.target.value})}/></label>}
 <label><input type="checkbox" checked={r.lower} onChange={()=>update({lower:!r.lower,cuts:r.cuts.slice().reverse()})}/>Lebih rendah lebih baik</label>
 <label>Format aktual<select value={r.format} onChange={e=>update({format:e.target.value as Rules['format']})}><option value="number">Angka</option><option value="percent">Persen (1 = 100%)</option></select></label>
 <small>Batas inklusif {r.lower?'≤':'≥'} dalam {r.mode==='target'?'% target':'nilai asli'}.</small></>}
 <label>Desimal<select value={r.digits} onChange={e=>update({digits:+e.target.value})}>{[0,1,2,3,4].map(x=><option key={x}>{x}</option>)}</select></label>
 {r.labels.map((l,i)=><div key={i} className="ek-rule">{i+1}<input aria-label={'Status '+(i+1)} maxLength={40} value={l} onChange={e=>update({labels:r.labels.map((x,j)=>i===j?e.target.value:x)})}/><input type="color" aria-label={'Warna '+(i+1)} value={r.palette[i]} onChange={e=>update({palette:r.palette.map((x,j)=>i===j?e.target.value:x)})}/>{i>0&&r.mode!=='score'&&<input type="number" aria-label={'Batas '+(i+1)} value={r.cuts[i-1]} onChange={e=>update({cuts:r.cuts.map((x,j)=>j===i-1?+e.target.value:x)})}/>}</div>)}
 <label>Minimal tercapai<select value={r.minimum} onChange={e=>update({minimum:+e.target.value})}>{r.labels.map((x,i)=><option key={i} value={i+1}>{x}</option>)}</select></label>
 <label>Narasi (kosong = otomatis)<textarea maxLength={500} value={r.story} onChange={e=>update({story:e.target.value})}/></label>
 <small>{'{BelowTarget} {TotalAssessment} {MinimumStatus} {LowestKPI} {LowestAchievement} {Achievement}'}</small>
 {invalid(r)&&<strong role="alert">{invalid(r)}</strong>}
 <Composer value={r.layout} change={layout=>update({layout})} metrics={metrics}/>
 </>}
 </div>
}
