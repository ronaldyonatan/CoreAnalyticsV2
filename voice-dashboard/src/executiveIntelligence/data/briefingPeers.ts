import { jecQ3_2026 as report } from './jecQ3_2026.ts';

// Jan–Sep 2026 / Jan–Sep 2025. Amounts in IDR billion. MIKA files in
// rupiah, SILO and HEAL in millions. Use profit attributable to the parent.
const filings='https://financialfilings.com/filings/';
const filing=(slug:string,id:string)=>filings+'pt-'+slug+'-tbk/interim-quarterly-report/2026/'+id+'/';
type Pair={current:number;previous:number};
function group(name:string, ticker:string, revenue:Pair, profit:Pair, admin:Pair, url:string) {
  const growth=(p:Pair)=>100*(p.current/p.previous-1);
  return {name,ticker,revenue,profit,admin,url,
    salesGrowth:growth(revenue),profitGrowth:growth(profit),adminGrowth:growth(admin),
    margin:100*profit.current/revenue.current, priorMargin:100*profit.previous/revenue.previous};
}
export const hospitals=[
  group('JEC','JECX',report.financial.revenue,report.financial.netProfitParent,report.expenses.generalAdministrative,
    report.sources.find(s=>s.id==='q3-2026-financial-statement')!.url),
  group('Siloam','SILO',{current:10491.955,previous:9425.533},{current:928.731,previous:761.342},
    {current:2230.078,previous:2032.059},filing('siloam-international-hospitals','75095039')),
  group('Mitra Keluarga','MIKA',{current:4267.467844756,previous:3980.506006559},{current:1084.849860154,previous:1016.964137179},
    {current:864.350953106,previous:862.762783505},filing('mitra-keluarga-karyasehat','74913978')),
  group('Hermina','HEAL',{current:5522.992,previous:5287.968},{current:303.318,previous:356.017},
    {current:1200.495,previous:1096.073},filing('medikaloka-hermina','74785687')),
];
export const indicators={
  salesGrowth:'Pertumbuhan pendapatan',profitGrowth:'Pertumbuhan laba induk',
  margin:'Margin laba induk',adminGrowth:'Pertumbuhan beban umum dan administrasi',
};
export type Indicator=keyof typeof indicators;
export type PeerSelection={key:'hospitals'|'eyes';focus:number;metric?:Indicator};
export const fmt=(n:number)=>n.toLocaleString('id-ID',{maximumFractionDigits:1,minimumFractionDigits:1});
const trend=(v:number)=>(v<0?'turun ':'naik ')+fmt(Math.abs(v))+' persen';
export const eyeSources={
  prospectus:'https://www.e-ipo.co.id/en/pipeline/get-propectus-file?id=352&type=',
  lasik:'https://snips.stockbit.com/unboxing-ipo/unboxing-ipo-jecx-operator-jaringan-jec-eye-hospitals-clinics-afiliasi-grup-emtek',
};
export const undaanLasik2025=17.8;
export const eyes=[
  {name:'RS Mata Undaan',period:'2025',source:'SWA · RS Mata Undaan',url:'https://swa.co.id/read/469661/dari-defisit-',
    title:'LASIK menjadi sumber pendapatan penting bagi kedua penyedia.',
    story:'Pada 2025, jaringan JEC membukukan pendapatan sekitar 927 miliar rupiah, sedangkan Rumah Sakit Mata Undaan sekitar 213 miliar. Yang menarik adalah peran LASIK. Di Undaan, omzetnya mencapai 17,8 miliar dan menempati posisi kedua setelah bedah. Di JEC, LASIK menghasilkan 129,1 miliar sebelum honor dokter. Karena cakupan dan dasar pencatatan berbeda, angka ini belum menunjukkan siapa yang menguasai pasar.',
    limit:'JEC mencakup satu grup. Undaan melaporkan satu rumah sakit. Omzet klinik LASIK Undaan dan pendapatan LASIK JEC sebelum honor dokter belum tentu memakai dasar yang sama.',
    rows:[{label:'Pendapatan 2025',jec:926.763,peer:212.9},{label:'LASIK 2025',jec:129.1,peer:undaanLasik2025}]},
  {name:'Cicendo',period:'2024 vs 2023',source:'Cicendo · Laporan operasional',url:'https://rsmatacicendo.go.id/images/File_PDF/Laporan_Keuangan_SAP_2024_Audited_KAP.pdf',
    title:'Pada 2024, pendapatan jasa layanan masyarakat Cicendo tumbuh lebih cepat.',
    story:'Untuk Cicendo, periode yang bisa kita sandingkan adalah tahun 2024 terhadap 2023. Pendapatan jasa layanan dari masyarakat di Cicendo tumbuh 11,5 persen, sedangkan pendapatan grup JEC tumbuh 7,6 persen. Cicendo merupakan badan layanan umum. Angka ini hanya mencakup satu pos pendapatannya, sehingga tidak bisa kita gunakan untuk membandingkan laba atau menyimpulkan perpindahan pasien.',
    limit:'Cicendo menggunakan pos jasa layanan dari masyarakat dalam laporan BLU, tanpa alokasi APBN. JEC menggunakan pendapatan grup. Cakupannya berbeda.',
    rows:[{label:'Pendapatan 2023',jec:825.085,peer:222.797123148},{label:'Pendapatan 2024',jec:887.715,peer:248.453869746}]},
  {name:'KMN EyeCare',period:'Profil jaringan',source:'KMN · Profil resmi',url:'https://www.klinikmatanusantara.com/id/tentang-kami/',
    title:'KMN mencantumkan empat lokasi layanan mata.',
    story:'KMN mencantumkan empat lokasi di Kemayoran, Kebon Jeruk, Jakarta Selatan, dan Semarang. Saya belum menemukan laporan pendapatan dan laba yang sebanding dengan JEC. Untuk menilai persaingan di lokasi tersebut, kita perlu membandingkan jumlah tindakan dan harga layanan yang sama di kota yang sama.'},
  {name:'SMEC',period:'Profil jaringan',source:'SMEC · Profil resmi',url:'https://rsmatasmec.com/corporate-profile',
    title:'SMEC menekankan teknologi dan keterjangkauan harga.',
    story:'SMEC menyebut dukungan lebih dari seratus dokter mata dan menekankan keterjangkauan harga. Profil ini memberi gambaran strategi mereka. Untuk mengetahui apakah strategi tersebut memengaruhi JEC, kita memerlukan data tarif dan volume tindakan per wilayah. Saya belum menemukan laporan laba dan pendapatan yang sebanding.'},
];

export function matchPeers(q:string,previous?:{key:string;focus:number;metric?:Indicator}): PeerSelection | undefined {
  const eye=[/undaan|undan\b/,/cicend[ou]/,/\bk\s*m\s*n\b|mata nusantara/,/sme[ck]\b/].findIndex(r=>r.test(q));
  const firm=[/silo\s*am|silo\b/,/mitra keluarga|\bmika\b/,/hermina|\bheal\b/].findIndex(r=>r.test(q));
  const compare=/pesaing|persaing|kompetitor|bandingkan|dibanding|perbandingan|komparasi|benchmark|competitor|versus|\bvs\b|rumah sakit lain|rs lain|rumah sakit umum|rs umum|grup rs|rs nasional|rumah sakit di indonesia/.test(q);
  const eyeTopic=eye>=0 || /(?:rumah sakit|klinik|rs|layanan) mata (?:lain|lainnya|di indonesia)|spesialis mata|pesaing mata|^rs mata$|^klinik mata$|^rumah sakit mata$/.test(q)
    || (compare && /(?:rumah sakit|klinik|rs|layanan) mata|eye care/.test(q));
  if(eyeTopic && firm<0) return {key:'eyes',focus:Math.max(0,eye)};
  const metric:Indicator|undefined=/margin|marjin/.test(q)?'margin':/beban umum|administrasi/.test(q)?'adminGrowth':
    /laba|profit/.test(q)?'profitGrowth':/revenue|pendapatan|pertumbuhan/.test(q)?'salesGrowth':undefined;
  const follow=previous?.key==='hospitals' && !!metric && /^(?:dan |kalau |bagaimana |bagaimana dengan )?(?:pertumbuhan )?(?:laba|margin|marjin|pendapatan|profit|beban umum|revenue)(?:nya| bersih| induk| administrasi| mereka| masing-masing| bagaimana| )*$/.test(q);
  if(firm<0 && !follow && !compare) return;
  if(firm<0 && !follow && !/pesaing|persaing|kompetit|benchmark|competitor|rumah sakit|\brs\b|hospital|industri/.test(q)) return;
  return {key:'hospitals',focus:firm>=0?firm+1:follow?previous.focus:0,
    metric:metric ?? (previous?.key==='hospitals'?previous.metric:undefined) ?? 'salesGrowth'};
}

export function peerStory({key,focus,metric='salesGrowth'}:PeerSelection){
  if(key==='eyes') return eyes[focus].story;
  const j=hospitals[0], p=hospitals[focus];
  const list=hospitals.slice(1).sort((a,b)=>b[metric]-a[metric]);
  const pct=(n:number)=>metric==='margin'?fmt(n)+' persen':trend(n);
  const item=indicators[metric];
  const label=metric==='margin'?'Margin laba induk':item.replace('Pertumbuhan ','');
  const profitContext=focus===0
    ? 'Dari keempat grup ini, JEC mencatat pertumbuhan paling lambat. Laba induk JEC dan Hermina turun, sementara Siloam dan Mitra Keluarga mencatat kenaikan.'
    : 'Pada saat yang sama, laba induk JEC '+trend(j.profitGrowth)+', sedangkan laba induk '+p.name+' '+trend(p.profitGrowth)+'.';
  const takeaway=metric==='salesGrowth'?profitContext+' Di JEC, penurunan LASIK hampir mengimbangi seluruh tambahan pendapatan poliklinik.':
    metric==='adminGrowth'?'Di JEC, kenaikan beban ini melampaui pertumbuhan pendapatan. Gaji dan tunjangan menjelaskan sebagian besar kenaikannya.':
    metric==='margin'?'Di JEC, dari setiap seratus rupiah pendapatan, sekitar lima rupiah menjadi laba bagi pemilik induk. Tahun lalu masih sekitar sembilan rupiah.'+
      (focus?' Pada '+p.name+', margin tahun lalu sebesar '+fmt(p.priorMargin)+' persen.':''):
    'Di JEC, tambahan laba kotor belum cukup untuk menutup kenaikan beban umum dan administrasi. Itu salah satu alasan laba turun meski pendapatan naik.';
  const start=focus===0 ? 'Selama sembilan bulan pertama 2026, '+label+' JEC '+pct(j[metric])+'. '+list.map(h=>h.name+' '+pct(h[metric])).join(', ')+'.' :
    'Jika kita bandingkan dengan '+p.name+', '+label.toLowerCase()+' JEC '+pct(j[metric])+', sedangkan '+p.name+' '+pct(p[metric])+'. Selisihnya '+fmt(Math.abs(j[metric]-p[metric]))+' poin persentase.';
  return start+' '+takeaway+' Jaringan rumah sakit umum memiliki bauran layanan yang berbeda dari JEC.';
}
