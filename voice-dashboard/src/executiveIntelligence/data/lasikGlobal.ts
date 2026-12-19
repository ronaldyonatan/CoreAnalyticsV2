import {growth} from './idx.ts';
import {fmt} from './briefingPeers.ts';

export const h1={previous:70.638,current:59.667};
const interim='https://financialfilings.com/filings/pt-nitrasanata-dharma-tbk/interim-quarterly-report/2026/59416320/';
export const billions=(value:number)=>value.toLocaleString('id-ID',{minimumFractionDigits:3,maximumFractionDigits:3});
const clarity={previous:19.916,current:22.489};
const euro='https://www1.hkexnews.hk/listedco/listconews/sehk/2026/0831/2026083102005.pdf';

// Compare each provider with its own prior year. Never pool revenue, fees or audit counts.
export const southeastAsia='Asia Tenggara';
export const worldRegions=['Asia', 'Hong Kong',southeastAsia,'Eropa'] as const;
type ForeignRegion=typeof worldRegions[number];
export type WorldRegion=ForeignRegion|'JEC';
export const snecName=/\b(s\s*n\s*e\s*c|singapore national e+ye cent(?:re|er))\b/;
const names:Record<ForeignRegion,RegExp>={
  'Asia Tenggara':/\b(asia tenggara|south[ -]?east asia|asean|singapura|singapore)\b/,
  Asia:/\b(asia|tiongkok|china|cina|aier)\b/,
  'Hong Kong':/\b(hong ?kong|clarity)\b/,
  Eropa:/\b(eropa|europe|jerman|inggris|germany|uk|euro\s?eyes)\b/,
};
export function matchWorldRegions(q:string):WorldRegion[]{
  if(snecName.test(q))return [southeastAsia];
  return worldRegions.filter(c=>names[c].test(q)&&(c!=='Asia'||!names[southeastAsia].test(q)));
}
const snec='https://www.snec.com.sg/our-specialties/clinical-interests/refractive-surgery/';
export const snecFees=[
  {name:'LASIK Bladeless',consultant:1940.20,senior:2049.20,url:snec+'lasik'},
  {name:'LASIK Xtra',consultant:2560,senior:2899.40,url:snec+'lasik-xtra'},
];
export const snecAudit={year:2014,patients:645,eyes:1276,url:snec+'audit-and-research'};
export type SnecTopic='fees'|'xtra'|'audit'|'income';
export function snecStory(topic?:SnecTopic){
  if(topic==='fees'||topic==='xtra'){
    const row=snecFees[topic==='xtra'?1:0];
    const price=row.consultant.toLocaleString('id-ID',{useGrouping:false,maximumFractionDigits:2});
    return 'Tarif '+row.name+' di Singapore National Eye Centre mulai dari '+price+' dolar Singapura per mata, termasuk pajak. Tarif bergantung pada dokter dan kategori pasien.';
  }
  const audit='Dalam audit LASIK tahun '+snecAudit.year+', SNEC mencatat '+snecAudit.patients+' pasien dengan '+snecAudit.eyes.toLocaleString('id-ID')+' mata yang dioperasi. Data historis ini tidak menunjukkan volume saat ini.';
  if(topic==='audit')return audit;
  if(topic==='income')return 'Saya belum menemukan pendapatan khusus LASIK SNEC di sumber publik yang diperiksa. Tarif per mata dan angka audit tahun 2014 tidak cukup untuk menghitung omzet atau pertumbuhan pendapatan.';
  return 'SNEC memublikasikan tarif per mata dan hasil audit LASIK. Keduanya disajikan terpisah dari pendapatan JEC karena jenis data dan tahunnya berbeda.';
}
export const jecInterim={name:'JEC · Indonesia',months:'Jan–Jun',amount:'Rp'+billions(h1.current)+' miliar',business:'LASIK sebelum honor dokter',rate:growth(h1)!,url:interim};
const euroMarket=(market:string,amount:string,rate:number,page:number)=>({
  name:'EuroEyes · '+market,months:'Jan–Jun',business:'Bedah laser refraktif',amount:'HK$'+amount+' juta',rate,url:euro+'#page='+page,
});
type Report={title:string;scope:string;source:string;rows:(typeof jecInterim)[]};
export const reports:Record<Exclude<WorldRegion,typeof southeastAsia>,Report>={
  JEC:{
    title:'Pendapatan LASIK JEC',scope:'Pendapatan LASIK grup sebelum honor dokter. Penyedia lain juga mencakup metode selain LASIK.',
    source:'JECX · Laporan keuangan semester I 2026, catatan 22',rows:[jecInterim],
  },
  Asia:{
    title:'Aier Eye Hospital · Layanan refraktif',scope:'Angka grup lintas negara mencakup semua layanan refraktif. Angka ini tidak menunjukkan pendapatan LASIK saja.',
    source:'Aier · Laporan semester I 2026, hlm. 33 (SZSE)',
    rows:[{name:'Aier Eye Hospital · Grup',months:'Jan–Jun',business:'Semua layanan refraktif',amount:'CNY 4,909 miliar',rate:6.32,url:'https://disc.static.szse.cn/disc/disk03/finalpage/2026-08-28/156f0d60-5eda-4904-bb99-2c22053558de.PDF#page=33'}],
  },
  'Hong Kong':{
    title:'Clarity Medical · Bedah laser',scope:'Clarity menggabungkan SMILE, SILK dan LASIK. Periode pelaporannya dimulai pada April.',
    source:'Clarity · Laporan interim 2026, hlm. 7 (HKEX)',
    rows:[{name:'Clarity Medical · Hong Kong',months:'Apr–Sep',amount:'HK$'+billions(clarity.current)+' juta',business:'SMILE, SILK dan LASIK',rate:growth(clarity)!,url:'https://www1.hkexnews.hk/listedco/listconews/sehk/2026/1210/2026121000354.pdf#page=7'}],
  },
  Eropa:{
    title:'EuroEyes · Bedah laser refraktif',scope:'Dua pasar dalam satu jaringan dengan periode dan kategori layanan yang sama. Kategori ini mencakup beberapa metode laser.',
    source:'EuroEyes · Laporan interim 2026, hlm. 44–45 (HKEX)',
    rows:[euroMarket('Jerman','62,0',19.3,44),euroMarket('Inggris','27,7',3.1,45)],
  },
};
// Group by provider region, with JEC first. The axis encodes growth, never currency amounts.
export const globalRows=(['JEC','Asia','Hong Kong','Eropa'] as const).flatMap(region=>
  reports[region].rows.map(row=>({...row,region,area:region==='Hong Kong'?'Asia':region==='JEC'?'Acuan':region})));

export const globalLimit=5*Math.ceil(Math.max(...globalRows.map(row=>Math.abs(row.rate)))/5)||5;

export function globalStory(region?:WorldRegion,revenue=false,topic?:SnecTopic){
  if(region===southeastAsia)return snecStory(topic);
  if(!region)return 'Pada semester pertama 2026, pendapatan LASIK JEC turun '+fmt(Math.abs(jecInterim.rate))+' persen'+(revenue?' menjadi '+billions(h1.current)+' miliar rupiah':'')+'. Pada periode yang sama, Aier dan EuroEyes mencatat pertumbuhan di layanan refraktif yang lebih luas. Clarity melaporkan periode April sampai September.';
  const report=reports[region];
  if(region==='Eropa')return 'Pada Januari sampai Juni 2026, pendapatan bedah laser EuroEyes di Jerman tumbuh 19,3 persen'+(revenue?' menjadi 62 juta dolar Hong Kong':'')+' dan di Inggris tumbuh 3,1 persen'+(revenue?' menjadi 27,7 juta dolar Hong Kong':'')+' dibanding periode yang sama pada 2025.';
  const row=report.rows[0];
  const when=region==='Hong Kong'?'April sampai September':'Januari sampai Juni';
  const amount=region==='Asia'?'4,909 miliar yuan':region==='Hong Kong'?'22,489 juta dolar Hong Kong':billions(h1.current)+' miliar rupiah';
  const service=region==='Asia'?'layanan refraktif grup Aier':region==='Hong Kong'?'bedah laser Clarity Medical':'LASIK JEC';
  return 'Pada '+when+' 2026, pendapatan '+service+(revenue?' sebesar '+amount+', ':' ')+(row.rate<0?'turun ':'naik ')+fmt(Math.abs(row.rate))+' persen dibanding bulan yang sama tahun 2025. '+report.scope;
}
