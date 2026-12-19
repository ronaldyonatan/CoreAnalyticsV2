import {branchComparison,money,priceLabel,type Price} from '../data/branchComparisons';
import {cities,network} from '../data/lasik';

function LowerPrice({gap,reference}:{gap:number;reference:string}){
  const detail='Rp'+money(-gap)+' jt lebih murah dari '+reference;
  return <span className="ls-price-mark" title={detail}>
    <span aria-hidden="true">↓ Lebih murah</span>
    <span className="ls-price-detail">{detail}</span>
  </span>;
}

function Quote({offer,reference,gap}:{offer:Price;reference?:string;gap?:number}){
  return <a className="ls-quote" target="_blank" rel="noreferrer" href={offer.url}>
    <span className="ls-price-line">
      <b>Rp{money(offer.value)} jt ↗</b>
      {reference&&gap!=null&&gap<0&&<LowerPrice gap={gap} reference={reference}/>}
    </span>
    <small>{offer.method} · {priceLabel(offer)}</small>
  </a>;
}

type Props={city:typeof cities[number];site:string;choose:(site:string)=>void};
export function BranchPrices({city,site,choose}:Props){
  const {groups,rows}=branchComparison(site,city.peers);
  const name='JEC '+site;

  return <>
    <div className="ls-choice">
      {city.sites.length>1 && <nav aria-label="Pilih cabang JEC">{city.sites.map(s=>
        <button key={s} aria-pressed={site===s} onClick={()=>choose(s)}>JEC {s}</button>)}</nav>}
      <div className="ls-price-note">
        <strong>Tarif publik · 2 mata</strong>
        <small>Kuning berarti lebih murah dalam kelompok yang sama. Metode, tahun, dan paket bisa berbeda.</small>
      </div>
    </div>
    <table aria-label={'Tarif dua mata dibanding JEC '+site} className="ls-price-table">
      <thead><tr><th scope="col">Penyedia</th>{groups.map(({group,reference})=>
        <th scope="col" key={group}>{group} · {reference?'vs '+name:'Tanpa acuan JEC'}</th>)}</tr></thead>
      <tbody>
        <tr><th scope="row"><a target="_blank" rel="noreferrer" href={network}>{name} ↗</a><small>{city.name} · Acuan</small></th>
          {groups.map(({group,reference})=><td key={group}>
            {reference?<Quote offer={reference}/>:<small>{group} · Tanpa acuan</small>}
          </td>)}
        </tr>
        {rows.map(row=><tr key={row.name}>
          <th scope="row"><a href={row.url} target="_blank" rel="noreferrer">{row.name} ↗</a><small>{row.site}</small></th>
          {row.cells.map((offers,i)=><td key={groups[i].group}>
            {offers.length?<div className="ls-price-offers">{offers.map(({offer,gap})=>
              <Quote key={offer.method} offer={offer} reference={groups[i].reference?name+' ('+groups[i].reference.method+')':undefined} gap={gap}/>
            )}</div>:<span aria-label="Tarif belum tersedia">—</span>}
          </td>)}
        </tr>)}
      </tbody>
    </table>
    <small>Promo kedaluwarsa dan harga tanpa acuan {name} tidak ditandai. Tanda — berarti tarif belum tersedia. Klik harga untuk membuka sumber.</small>
    <small>Tarif dapat berbeda antar lokasi. {groups[0].reference&&'Harga SMILE JEC belum termasuk konsultasi, pemeriksaan awal dan obat. '}{city.peers.some(p=>p.name==='EyeQu')&&'Paket EyeQu mencakup skrining dan obat.'}</small>
  </>;
}
