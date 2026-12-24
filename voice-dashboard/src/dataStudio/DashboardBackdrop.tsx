import type {DashboardBackdrop} from './dashboardPersistence'
import './dashboard-backdrop.css'

const patterns = {
  plain:'Polos', cosmic:'Cosmic', aurora:'Aurora', contour:'Kontur', grid:'Grid'
} satisfies Record<DashboardBackdrop['pattern'],string>

export function BackdropLayer({value}:{value:DashboardBackdrop}) {
  if(value.pattern==='plain')return null
  return <span aria-hidden="true" className="dd-scenery" data-pattern={value.pattern} data-motion={value.animated||undefined}/>
}

export function BackdropPicker({value,base,change,legacy}:{
  legacy:boolean; value?:DashboardBackdrop; base:string; change:(next:DashboardBackdrop|undefined)=>void
}) {
  return <fieldset className="dd-motifs">
    <legend>Latar dashboard · Semua halaman</legend>
    <div className="dd-motif-list">
      {(Object.keys(patterns) as DashboardBackdrop['pattern'][]).map(pattern=>{
        const selected=value?.pattern===pattern
        const next={pattern,animated:pattern!=='plain' && !!value?.animated}
        return <button type="button" key={pattern} aria-pressed={selected} onClick={()=>change(next)}>
          <span className="dd-swatch" style={{background:base}}>
            <BackdropLayer value={{pattern,animated:selected && next.animated}}/>
          </span>
          {patterns[pattern]}
        </button>
      })}
    </div>
    {value && value.pattern!=='plain' && <label>
      <input type="checkbox" checked={value.animated} onChange={e=>change({...value,animated:e.target.checked})}/>
      Animasi lembut
    </label>}
    {legacy && value && <button type="button" onClick={()=>change(undefined)}>Kembali ke tampilan lama</button>}
    <p className="dd-note">{value?'Motif mengikuti tema aktif. Aktifkan latar transparan pada kartu agar motif lebih terlihat.':'Tampilan lama masih aktif. Pilih motif untuk mengganti latar semua halaman.'}</p>
  </fieldset>
}
