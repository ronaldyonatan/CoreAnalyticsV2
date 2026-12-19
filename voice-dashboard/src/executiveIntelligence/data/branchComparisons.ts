// IDR millions per TWO eyes. Keep list prices, dated estimates and expired
// packages separate. Never infer a tariff from a group or branch's turnover.
const jec='https://jec.co.id/id/article/yuk-cari-tahu-tentang-relex-smile-dan-biayanya';
const ciputra='https://ciputrasmgeyeclinic.com/biaya-lasik-mata-informasi-perbandingan-dan-biaya/';
const nec='https://nationaleyecenter.id/biaya-lasik-mata-minus/';
const rsi='https://banjarbaru.rsisultanagung.co.id/blog/detail/4';
const eyequ='https://www.eyequ.com/promos/promo-lasik-smile-pro';
const archive='https://www.harga.web.id/info-biaya-lasik-mata-di-sejumlah-klinik-mata-rumah-sakit-yang-ada-di-indonesia.info';
const kmn='https://www.klinikmatanusantara.com/id/ketahui-lebih-lanjut/info-kesehatan-mata-dari-kmn-eyecare/artikel/lasik-mata-ini-hal-yang-perlu-anda-ketahui';

type Method='Z-LASIK'|'7D LASIK'|'Femto LASIK'|'LASIK'|'SMILE'|'SMILE Pro';
const basisLabels={
  published:'2026',packageEstimate:'Estimasi paket 2026',archive:'Estimasi 2025 · Harga.web.id',
  promo:'Promo berakhir 31 Mar 2026',historical:'Arsip 2024',kmnEstimate:'Estimasi KMN 2025',
};
export type Price={method:Method;value:number;url:string;basis:keyof typeof basisLabels};
const price=(method:Method,value:number,url:string,basis:Price['basis']='published'):Price=>({method,value,url,basis});
export const priceLabel=(offer:Price)=>basisLabels[offer.basis];
const smilePro=price('SMILE Pro',34.5,jec);
const zLasik=price('Z-LASIK',30,archive,'archive');
const jakartaLasik=price('7D LASIK',31.05,archive,'archive');
const ciputraLasik=price('Femto LASIK',25,ciputra);
const eyequRates=[price('LASIK',22,eyequ,'promo'),price('SMILE Pro',27.5,eyequ,'promo')];

export const priceGroups=['SMILE','LASIK'] as const;
type PriceGroup=typeof priceGroups[number];
const groupOf=(offer:Price):PriceGroup=>offer.method.startsWith('SMILE')?'SMILE':'LASIK';
const branchRates:Record<string,Price[]>={
  Kedoya:[smilePro,jakartaLasik], Menteng:[zLasik],
  Candi:[price('SMILE',32,jec)], Java:[price('SMILE',33,jec)], Orbita:[smilePro],
};
const competitors:Record<string,Price[]>={
  'Ciputra SMG':[ciputraLasik,price('SMILE',32,ciputra),price('SMILE Pro',36,ciputra)],
  'KMN EyeCare':[price('LASIK',28,kmn,'kmnEstimate')],
  'SILC Lasik Center':[price('Z-LASIK',31.05,archive,'archive')],
  'EyeQu':eyequRates,
  'RSI Sultan Agung':[price('Femto LASIK',25.5,rsi,'historical'),price('SMILE',29.9,rsi,'historical')],
  'National Eye Center':[price('Femto LASIK',35,nec,'packageEstimate'),price('SMILE',40,nec,'packageEstimate')],
};
export const money=(n:number)=>n.toLocaleString('id-ID',{maximumFractionDigits:2});
export function branchComparison(site:string,peers:{name:string;site:string;url:string}[]){
  // Compare two-eye prices only within the selected branch and procedure family.
  // The promo entries in this dataset are expired and remain visible for context.
  const groups=priceGroups.map(group=>({
    group,reference:branchRates[site].find(offer=>groupOf(offer)===group),
  }));
  const rows=peers.map(peer=>({
    ...peer,
    cells:groups.map(({group,reference})=>(competitors[peer.name]??[])
      .filter(offer=>groupOf(offer)===group)
      .map(offer=>({
        offer,
        gap:reference && offer.basis!=='promo' && reference.basis!=='promo'
          ?(Math.round(offer.value*100)-Math.round(reference.value*100))/100:undefined,
      }))),
  }));
  return {groups,rows};
}

export function branchStory(site:string,peers:Parameters<typeof branchComparison>[1]){
  const {groups,rows}=branchComparison(site,peers);
  const sentences:string[]=[];
  let cheaper=false;
  for(const [index,{reference}] of groups.entries()){
    if(!reference)continue;
    const basis=reference.basis==='archive'?'Menurut estimasi pihak ketiga tahun 2025, ':'Pada 2026, ';
    sentences.push(basis+'tarif '+reference.method+' dua mata di JEC '+site+' sebesar '+money(reference.value)+' juta rupiah.');
    for(const row of rows){
      for(const {offer,gap} of row.cells[index]){
        if(gap==null||gap>=0)continue;
        cheaper=true;
        const period=offer.basis===reference.basis?'':' ('+priceLabel(offer)+')';
        sentences.push(offer.method+' di '+row.name+period+' lebih murah '+money(-gap)+' juta rupiah dari JEC '+site+'.');
      }
    }
  }
  if(cheaper)sentences.push('Metode, tahun, dan isi paket bisa berbeda. Selisih harga belum membuktikan pasien berpindah.');
  else if(rows.some(row=>row.cells.flat().some(item=>item.gap!=null)))sentences.push('Tidak ada tarif pembanding yang lebih rendah dalam kelompok yang sama.');
  else sentences.push('Belum ada tarif yang bisa dibandingkan dalam kelompok yang sama. Promo yang sudah berakhir tidak dihitung.');
  return sentences.join(' ');
}
