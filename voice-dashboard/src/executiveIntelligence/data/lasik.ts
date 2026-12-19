import {globalStory,matchWorldRegions,h1,billions,snecName,southeastAsia,type SnecTopic,type WorldRegion} from './lasikGlobal.ts';
export {h1,billions} from './lasikGlobal.ts';
import {branchStory} from './branchComparisons.ts';
import {jecQ3_2026} from './jecQ3_2026.ts';
import {source} from './briefingAnalysis.ts';
import {eyes,fmt,undaanLasik2025} from './briefingPeers.ts';
import {growth,period,type Filing} from './idx.ts';

export const network='https://lasik.jec.co.id/';
const ciputra='https://ciputrasmgeyeclinic.com/kontak/';
const provider=(name:string,site:string,url:string)=>({name,site,url});
// Snapshot of advertised treatment sites. A referral desk or doctor listing
// alone never counts as an operating site. Count each provider once per city.
export const cities=[
  {name:'Jakarta',match:/jakarta|kedoya|menteng|kebon jeruk|silc|\bkmn\b/,sites:['Kedoya','Menteng'],
    peers:[
      provider('Ciputra SMG','Kuningan dan Pondok Indah',ciputra),
      provider('KMN EyeCare','Kebon Jeruk','https://www.klinikmatanusantara.com/id/lasik-promo-perfect-vision'),
      provider('SILC Lasik Center','Jakarta Pusat','https://silclasikcenter.com/klinik/id'),
      provider('EyeQu','Kelapa Gading','https://www.eyequ.com/services/lasik')],
    check:'Pisahkan Kedoya dan Menteng. Bandingkan berapa pasien yang menjalani tindakan setelah skrining, menurut asal pasien dan alasan pembatalan.'},
  {name:'Semarang',match:/semarang|candi|sultan agung|jawa tengah/,sites:['Candi'],
    peers:[provider('RSI Sultan Agung','LASIK Center Semarang · Femto LASIK','https://banjarbaru.rsisultanagung.co.id/blog/detail/4')],
    check:'Bandingkan rujukan yang masuk dengan tindakan yang selesai di Candi. Pisahkan konsultasi lokal dari tindakan yang dilakukan di luar kota.'},
  {name:'Surabaya',match:/\bjava\b|surabaya|undaan|undan\b|jawa timur|national eye center|\bnec\b/,sites:['Java'],
    peers:[provider('RS Mata Undaan','Omzet klinik LASIK 2025 · Rp17,8 miliar',eyes[0].url),
      provider('National Eye Center','Pusat LASIK Surabaya','https://nationaleyecenter.id/nec-general/'),
      provider('Ciputra SMG','Ciputra World Surabaya',ciputra)],
    check:'Klinik LASIK Undaan mencatat omzet 17,8 miliar rupiah pada 2025. Untuk mengukur perpindahan pasien, cek alasan batal di JEC Java dan volume tindakan tiap penyedia pada bulan yang sama.'},
  {name:'Makassar',match:/maka[s]{1,2}ar|orbita|sulawesi selatan/,sites:['Orbita'],
    peers:[provider('EyeQu','Rappocini','https://eyequ.com/branches/eyequ-makassar')],
    check:'Pisahkan tindakan LASIK dan SMILE di Orbita. Periksa apakah calon pasien memilih metode lain di JEC atau menyebut pindah ke penyedia lain.'},
];
export const areas=['Jaringan JEC',...cities.map(c=>c.name),'Global'];
export const globalIndex=areas.length-1;
export const providers=new Set(cities.flatMap(c=>c.peers.map(p=>p.name))).size;
export const locations=cities.reduce((n,c)=>n+c.sites.length,0);
export const annualLasik={
  current:129.104,previous:131.571,
  url:'https://fliphtml5.com/JECEyeHospital/uwsc/FA_Upload_Annual_Report_Annual_Report_JEC_2025_-_Hires/332/',
};
export const undaan={name:eyes[0].name,value:undaanLasik2025,url:eyes[0].url};
export function matchLasik(q:string,prior?:{key:string;focus:number;site?:string;revenue?:boolean;patients?:boolean;eyes?:boolean;continent?:WorldRegion}) {
  const explicit=snecName.test(q)||/lasik|lasic|lasig|la sik|\bsmile\b|euro\s?eyes|aier eye|clarity medical|vision eye institute|international eye hospital|\bopty\b|\bisec\b|asia pacific eye cent(?:re|er)/.test(q);
  const follow=prior?.key==='lasikPeers'||(prior?.key==='services'&&prior.focus===2);
  if(!explicit && (!follow || /laba|profit|margin|administrasi|beban|kas operasi|neraca|rumah sakit(?! mata undaan)|rs & klinik|hermina|siloam|mitra keluarga/.test(q))) return;
  const matches=cities.flatMap((c,i)=>c.match.test(q.replace(snecName,""))?[i+1]:[]);
  const regions=matchWorldRegions(q);
  const overview=prior?.key==='lasikPeers'&&prior.focus===globalIndex&&/ringkasan|semua penyedia|bandingkan semua/.test(q);
  const global=overview||regions.length>0||/global|internasional|dunia|luar negeri|benua|euro\s?eyes/.test(q);
  const coverage=/cakupan|coverage|wilayah|per kota|nasional|indonesia|lokasi|cabang|daerah|jaringan|kota mana|regional|geografis|bali|bandung|medan|denpasar|yogyakarta/.test(q);
  const competition=/saing|kompetit|banding|komparasi|benchmark|competitor|versus|\bvs\b|gerus|pangsa|pindah|tertekan|ciputra|eye\s?qu/.test(q);
  const current=prior?.key==='lasikPeers'&&cities[prior.focus-1];
  const wantsEyes=/per mata|jumlah mata|berapa mata|operasi mata|jumlah (?:tindakan|operasi)|mata yang dioperasi/.test(q)&&!/harga|tarif|biaya|omzet|omset|pendapatan|revenue/.test(q);
  const patientIntent=wantsEyes||/pasien|patient|sebaran|menyebar|distribusi|komposisi|porsi|pangsa|volume/.test(q)&&!/per pasien|pendapatan|omzet|omset|gerus|pindah/.test(q) && (!/tarif|harga/.test(q)||/jumlah pasien|growth pasien/.test(q));
  const wantsRevenue=/pendapatan|omzet|omset|revenue|penjualan/.test(q) && !/per pasien|per tindakan|per mata/.test(q);
  const unavailable=/\b(amerika|australia|oseania|oceania|afrika|africa|opty|isec|brasil|brazil|kanada|canada|mesir|egypt|lasik ?md|vision eye institute|international eye hospital|asia pacific eye cent(?:re|er))\b/.test(q);
  // null stops the general FAQ from answering a missing market with JEC figures.
  if(unavailable)return null;
  const followGlobal=prior?.key==='lasikPeers'&&prior.focus===globalIndex&&(!coverage||/skala jaringan/.test(q))&&!matches.length;
  const wantsFees=/harga|tarif|biaya|ongkos|xtra|bladeless/.test(q);
  if(!matches.length&&(regions.includes(southeastAsia)||followGlobal&&prior.continent===southeastAsia&&!global&&
      (wantsRevenue||patientIntent||wantsFees||/audit|2014|pertumbuhan|growth/.test(q)))){
    const topic:SnecTopic|undefined=wantsFees?(/xtra/.test(q)?'xtra':'fees'):wantsRevenue||/pertumbuhan|growth/.test(q)?'income':
      patientIntent||/audit|2014/.test(q)?'audit':undefined;
    return {key:'lasikPeers' as const,focus:globalIndex,continent:southeastAsia,snecTopic:topic} as const;
  }
  if(!matches.length&&(global||followGlobal&&(wantsRevenue||/pertumbuhan|growth|skala jaringan/.test(q)))){
    if(patientIntent||/harga|tarif|biaya/.test(q))return null;
    const continent=global?(regions.length===1?regions[0]:undefined):prior?.continent;
    const sales=wantsRevenue||followGlobal&&prior.revenue&&!/growth|pertumbuhan/.test(q);
    return {key:'lasikPeers' as const,focus:globalIndex,...(continent?{continent}:{}),...(sales?{revenue:true}:{})};
  }
  const revenue=wantsRevenue || (prior?.key==='lasikPeers' && prior.revenue && !/tarif|biaya|harga|kinerja|pesaing lasik/.test(q));
  const patients=!global&&(patientIntent||prior?.key==='lasikPeers'&&prior.patients&&!/pendapatan|omzet|omset|penjualan|revenue|tarif|biaya|harga|kinerja|pesaing lasik/.test(q));

  const mode=patients?{patients:true,...(wantsEyes||prior?.eyes&&!/pasien|patient/.test(q)?{eyes:true}:{})}:revenue?{revenue:true}:{};
  const pricing=/tarif|biaya|harga|angka|selisih/.test(q);
  if(current && !matches.length && !global && !coverage && (patientIntent||wantsRevenue||pricing||/ciputra|eye\s?qu/.test(q))){
    return {key:'lasikPeers' as const,focus:prior.focus,site:prior.site,...mode};
  }
  if(!matches.length&&!global&&!coverage&&!competition&&!pricing&&!wantsRevenue&&!patientIntent) return;
  if(!explicit&&/^(bandingkan dengan pesaing|bagaimana dengan pesaing lainnya)$/.test(q))return;
  // Never imply that a named competitor has LASIK data at the wrong location.
  const focus=matches.length===1?matches[0]:0;
  const sites=cities[focus-1]?.sites.filter(site=>q.includes(site.toLowerCase()));
  const site=sites?.length===1?sites[0]:undefined;
  return {key:'lasikPeers' as const,focus,...mode,...(site?{site}:{})};
}

export function supportsLasikQuestion(q:string,selection:{focus:number;revenue?:boolean;patients?:boolean;eyes?:boolean;continent?:WorldRegion;snecTopic?:SnecTopic},filing?:Filing){
  if(/prediksi|proyeksi|harga saham|target|ebitda/.test(q))return false;
  if(selection.continent===southeastAsia){
    return (q.match(/\b20\d{2}\b/g)??[]).every(y=>y===(selection.snecTopic==='audit'?'2014':'2026'));
  }
  if(selection.eyes)return (q.match(/\b20\d{2}\b/g)??[]).every(y=>y==='2025'||y==='2024');
  const global=selection.focus===globalIndex;
  const year=global?'2026':filing?.end.slice(0,4)??'2026';
  return (q.match(/\b20\d{2}\b/g)??[]).every(y=>y===year||(selection.patients&&y===String(Number(year)-1))||(!global&&selection.revenue&&y==='2025'));
}

export function trend(filing?:Filing){
  const pair=filing?filing.values.lasik:jecQ3_2026.services.lasik;
  const label=filing?period(filing):'9M 2026';
  const previous=filing?period(filing,true):'9M 2025';
  const url=filing?.url??source.url;
  const rate=pair?growth(pair):null;
  // Only bridge the two reviewed filings. Never subtract an old half-year
  // from a later annual report or a restated nine-month result.
  const reviewed=jecQ3_2026.services.lasik;
  const bridge=label==='9M 2026' && pair?.current===reviewed.current && pair.previous===reviewed.previous ?
    {q3:growth({current:pair.current-h1.current,previous:pair.previous-h1.previous})!,
      share:100*(h1.previous-h1.current)/(pair.previous-pair.current)}:null;
  return {pair,label,previous,url,rate,bridge};
}

export function lasikStory(focus:number,filing?:Filing,branch?:string,revenue=false,continent?:WorldRegion,snecTopic?:SnecTopic){
  if(focus===globalIndex)return globalStory(continent,revenue,snecTopic);
  if(revenue){
    const city=cities[focus-1];
    const {pair,rate,label}=trend(filing);
    const when=label.replace(/^(\d+)M /,'$1 bulan pertama tahun ').replace(/^FY /,'tahun ');
    const group=pair?'Pendapatan LASIK grup JEC pada '+when+' sebesar '+billions(pair.current)+' miliar rupiah sebelum honor dokter'+
      (rate===null?'.':rate===0?', sama dengan periode tahun lalu.':', '+(rate<0?'turun ':'naik ')+fmt(Math.abs(rate))+' persen dibanding periode yang sama tahun lalu.') :
      'Pendapatan LASIK grup JEC belum tersedia untuk '+when+'.';
    const local=city?'Laporan publik belum merinci pendapatan LASIK JEC '+(branch??city.sites[0])+'. ':'';
    const peer=!city || city.peers.some(p=>p.name===undaan.name)?
      ' Pada 2025, klinik LASIK RS Mata Undaan di Surabaya mencatat omzet '+fmt(undaan.value)+' miliar rupiah. Angka satu klinik ini tidak bisa dibandingkan langsung dengan seluruh grup JEC.':
      ' Angka khusus LASIK pesaing di '+city.name+' belum tersedia.';
    return local+group+' Pada tahun 2025, grup JEC membukukan '+billions(annualLasik.current)+' miliar rupiah dari LASIK.'+peer;
  }
  const city=cities[focus-1];
  if(city) {
    const site=branch && city.sites.includes(branch)?branch:city.sites[0];
    return branchStory(site,city.peers)+' '+city.check;
  }
  const {rate,label,bridge}=trend(filing);
  const spokenPeriod=label.replace(/^(\d+)M /,'$1 bulan pertama tahun ').replace(/^FY /,'tahun ');
  const lead=rate===null?'Pertumbuhan LASIK JEC belum tersedia untuk '+spokenPeriod+'.':
    'Pendapatan LASIK JEC pada '+spokenPeriod+' '+(rate===0?'tetap':(rate<0?'turun ':'naik ')+fmt(Math.abs(rate))+' persen')+' dibanding periode yang sama tahun lalu.';
  return lead+(bridge?' Sebesar '+fmt(bridge.share)+' persen dari penurunan terjadi pada semester pertama. Pada Juli sampai September, penurunan melambat menjadi '+fmt(-bridge.q3)+' persen.':'')+
    ' Di Jakarta dan Surabaya ada beberapa penyedia LASIK lain. Kehadiran mereka belum membuktikan pasien JEC berpindah. Periksa jumlah tindakan dan pendapatan per tindakan di kota yang sama, lalu telusuri alasan pasien batal.';
}

// Matched, aggregated procedure counts supplied for the same two periods.
export function sampleShare(values:string[]){
  if(values.length!==4 || !values.every(x=>/^\d{1,9}$/.test(x)))return;
  const [before,after,otherBefore,otherAfter]=values.map(Number);
  if(!before&&!otherBefore || !after&&!otherAfter)return;
  const prior=100*before/(before+otherBefore), current=100*after/(after+otherAfter);
  return {prior,current,delta:current-prior,opposite:after<before&&otherAfter>otherBefore};
}
