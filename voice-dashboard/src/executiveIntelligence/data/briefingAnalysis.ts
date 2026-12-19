import { jecQ3_2026 as report } from './jecQ3_2026.ts';

// JECX consolidated interim statements, 30 Sep 2026. Note numbers are shown
// in the dashboard. Store source amounts in Rp million so bridges sum exactly.
export const source = report.sources.find(s => s.id === 'q3-2026-financial-statement')!;
type Amount = { current: number; previous: number };
function million(m: Amount) {
  return [Math.round(m.current * 1000), Math.round(m.previous * 1000)] as const;
}
const f = report.financial, e = report.expenses, b = report.balanceSheet;
export type Row = {
  label: string; current: number; previous: number; change: number;
  next?: string; cost: boolean;
};
function row(label: string, current: number, previous: number, next?: string, cost = false): Row {
  return { label, current, previous, next, cost, change: current - previous };
}
function expense(label: string, current: number, previous: number, next?: string) {
  return row(label,current,previous,next,true);
}
const net = row('Laba bersih induk', ...million(f.netProfitParent));
const revenue = row('Pendapatan', ...million(f.revenue), 'services');
const gross = row('Laba kotor', ...million(f.grossProfit), 'gross');
const operating = row('Laba usaha', ...million(f.operatingProfit), 'regions');
const period = row('Laba berjalan', ...million(f.profitForPeriod));
const admin = expense('Umum & administrasi', ...million(e.generalAdministrative), 'admin');
const finance = expense('Beban keuangan', ...million(e.financeCost),'finance');
const marketing = expense('Pemasaran', ...million(e.marketing),'marketing');
const cogs = expense('Beban pokok',273820,270243,'cost');
const finIncome = row('Pendapatan keuangan',1547,2602);
const tax = expense('Pajak penghasilan',19341,21943);
const minority = expense('Bagian nonpengendali',2978,343);
const pnl = [
  gross, admin, marketing, row('Penghasilan lain',3218,2718), expense('Beban lain',7989,9427)
];
const preTax = [...pnl,finIncome,finance];
const serviceRows = Object.values(report.services).map(s=>row(s.label,...million(s)));
const regions = ['Jawa','Sulawesi','Bali','Eliminasi'];
export type View = {
  title: string; note: string; scene: number; rows: Row[]; focus: number;
  total?: Row; insight: string; caution?: string; balance?: boolean;
};
export const views: Record<string, View> = {
  profit: {title:'Laba bersih pemilik induk',note:'Laba rugi · Cat. 25–27',scene:3,total:net,
    rows:[...preTax,tax,minority],focus:1,insight:'Tekanan terbesar muncul setelah laba kotor, pada beban umum dan administrasi.',
    caution:'Bagian nonpengendali mengurangi porsi laba induk. Ini alokasi laba, bukan biaya.'},
  operations:{title:'Laba usaha',note:'Laba rugi · Cat. 25–26',scene:3,total:operating,rows:pnl,focus:1,
    insight:'Kenaikan beban umum dan administrasi melampaui tambahan laba kotor.'},
  period:{title:'Laba berjalan konsolidasi',note:'Laba rugi · Cat. 18, 25–27',scene:3,total:period,rows:[...preTax,tax],focus:1,
    insight:'Beban administrasi memberi tekanan terbesar sebelum pembagian laba ke pemilik.'},
  gross:{title:'Laba kotor',note:'Cat. 23–24',scene:3,total:gross,rows:[revenue,cogs],focus:0,
    insight:'Pendapatan bertambah lebih cepat daripada beban pokok.'},
  admin:{title:'Beban umum & administrasi',note:'Cat. 25b',scene:3,total:admin,focus:0,
    insight:'Gaji dan tunjangan menyumbang kenaikan terbesar. Insentif top contributor dan top talent turun.',
    caution:'Catatan ini tidak memisahkan dampak perubahan jumlah pegawai dan tingkat gaji.',
    rows:[row('Gaji & tunjangan',182506,159340),row('Pajak dalam beban umum',5906,2101),
      row('Jasa profesional',6093,3101),row('Utilitas',23819,20873),row('Pemeliharaan sarana',38744,36762),
      row('Manajemen',9424,7464),row('Langganan',3541,1958),row('Outsource',4759,3563),
      row('Legal & perizinan',2680,2119),row('Transportasi',3720,3443),row('Amortisasi hak guna',6221,5970),
      row('Pendidikan',1224,1655),row('Lain-lain',2323,2852),row('Penyusutan aset tetap',31253,32238),
      row('Top contributor & talent',8939,16726)]},
  finance:{title:'Beban keuangan',note:'Cat. 27',scene:3,total:finance,focus:0,
    insight:'Hampir seluruh kenaikan berasal dari administrasi bank. Bunga utang bank justru turun.',
    rows:[row('Administrasi bank',6374,338),row('Bunga sewa',3472,3265),row('Bunga lainnya',210,201),row('Bunga utang bank',15806,15965)]},
  marketing:{title:'Beban pemasaran',note:'Cat. 25a',scene:3,total:marketing,focus:0,
    insight:'Promosi bertambah lebih besar daripada iklan.',rows:[row('Promosi',6110,4622),row('Iklan',7652,6556),row('Lain-lain',42,36)]},
  cost:{title:'Beban pokok pendapatan',note:'Cat. 24',scene:3,total:cogs,focus:0,
    insight:'Gaji dan tunjangan langsung mencatat kenaikan terbesar dalam beban pokok.',
    rows:[row('Gaji & tunjangan langsung',16279,14508),row('Obat & perlengkapan',214088,212769),row('Penyusutan',43453,42966)]},
  services:{title:'Pendapatan per layanan',note:'Cat. 23',scene:2,total:revenue,focus:2,
    insight:'LASIK turun paling besar. Poliklinik memberi tambahan pendapatan tertinggi.',
    caution:'Nilai layanan sebelum honor dokter. Volume tindakan dan tarif tidak dirinci.',
    rows:[...serviceRows,row('Layanan lain',9682,7809),row('Administrasi pasien',14534,14137),expense('Honor dokter',225021,220695)]},
  balance:{title:'Posisi keuangan',note:'Neraca · Cat. 16, 19',scene:4,balance:true,focus:1,
    insight:'Penurunan liabilitas terutama terlihat pada pinjaman bank yang jatuh tempo dalam setahun.',
    caution:'Baris rincian termasuk dalam total masing-masing.',rows:[
      row('Aset',...million(b.assets)),row('Liabilitas',...million(b.liabilities)),row('Ekuitas',...million(b.equity)),
      row('Aset lancar',420265,377149),row('Liabilitas lancar',277905,547402),
      row('Utang bank jatuh tempo',9526,260654),row('Utang bank jangka pendek',0,6750),row('Utang bank jangka panjang',20944,0)]},
  regions:{title:'Laba usaha per wilayah',note:'Cat. 33',scene:3,total:operating,focus:0,
    insight:'Jawa mencatat penurunan laba usaha terbesar. Kerugian usaha Sulawesi mengecil.',
    rows:[row(regions[0],96119,112256),row(regions[1],-7945,-11002),row(regions[2],-1408,-169),row(regions[3],-3362,2031)]},
  regionalRevenue:{title:'Pendapatan per wilayah',note:'Cat. 33',scene:1,total:revenue,focus:0,
    insight:'Jawa menyumbang pertambahan pendapatan terbesar secara nominal.',
    rows:[row('Jawa',616775,604616),row('Sulawesi',75227,74609),row('Bali',14949,12222)]},
  regionalProfit:{title:'Laba berjalan per wilayah',note:'Cat. 33',scene:3,total:period,focus:0,
    insight:'Penurunan nominal terbesar ada di Jawa. Angka wilayah mencakup kepentingan nonpengendali.',
    rows:[row('Jawa',61330,79426),row('Sulawesi',-19135,-19179),row('Bali',-2690,-2090),row('Eliminasi',243,5849)]},
  cash:{title:'Arus kas operasi',note:'Arus kas konsolidasian',scene:4,total:row('Kas neto operasi',90716,133096),focus:1,
    insight:'Pembayaran ke dokter, pemasok, dan pihak lain meningkat lebih besar daripada penerimaan pelanggan.',
    rows:[row('Kas dari pelanggan',919403,900457),expense('Dokter, pemasok & lainnya',599348,532771),expense('Karyawan',198768,191608),
      expense('Pembayaran pajak',27881,30131),row('Pengembalian pajak',11568,512),expense('Pembayaran bunga',15805,15965),row('Penerimaan bunga',1547,2602)]},
  funding:{title:'Arus kas pendanaan',note:'Arus kas · Cat. 19–21',scene:4,total:row('Kas neto pendanaan',11523,-90420),focus:2,
    insight:'Penerbitan saham baru menambah kas. Pembayaran utang bank menjadi arus keluar terbesar.',
    caution:'Kas masuk dari saham baru berbeda dari nilai penawaran IPO. Biaya emisi dicatat pada tambahan modal disetor.',
    rows:[row('Penarikan utang bank',238950,10000),expense('Pelunasan utang bank',475884,34244),row('Penerbitan saham baru',376184,0),
      expense('Pembayaran sewa',5669,21465),expense('Pembelian saham treasuri',0,390),row('Pelepasan saham treasuri',75,7514),
      row('Setoran nonpengendali',3675,7911),expense('Dividen anak usaha',16703,11657),expense('Dividen kas',109105,48089)]},
};

export type Selection = { key: string; focus: number };
const aliases: [RegExp,string,number?][] = [
  [/pemeliharaan/,'admin',4], [/langganan/,'admin',6], [/outsource|alih daya/,'admin',7],
  [/perizinan|legal/,'admin',8], [/transportasi/,'admin',9], [/amortisasi/,'admin',10],
  [/pendidikan/,'admin',11], [/penyusutan aset tetap/,'admin',13], [/pajak dalam beban umum/,'admin',1],
  [/obat|perlengkapan/,'cost',1], [/penyusutan/,'cost',2],
  [/bunga lainnya/,'finance',2], [/pendapatan keuangan/,'profit',5],
  [/nonpengendali/,'profit',8], [/pajak penghasilan/,'period',7],
  [/administrasi bank|admin bank/,'finance',0], [/bunga (utang )?bank/,'finance',3],
  [/beban keuangan|biaya keuangan|finance cost|bunga sewa/,'finance'],
  [/gaji.*(langsung|pokok)/,'cost',0], [/gaji|tunjangan|salar/,'admin',0], [/jasa profesional/,'admin',2],
  [/utilitas/,'admin',3], [/talent|kontributor/,'admin',14], [/administrasi pasien/,'services',7],
  [/administrasi|administrative|\bg&a\b|beban umum/,'admin'],
  [/iklan/,'marketing',1], [/promosi|pemasaran|marketing/,'marketing'], [/beban pokok|hpp|cogs/,'cost'],
  [/honor dokter/,'services',8], [/lasik|lasig|lasic/,'services',2], [/surgery|bedah/,'services',0],
  [/poli(klinik|clinic)|polyclinic/,'services',1], [/farmasi|pharmacy/,'services',3],
  [/optik|optical/,'services',4], [/rawat inap|inpatient/,'services',5],
  [/dividen|dividend/,'funding',8], [/pelunasan|pembayaran utang/,'funding',1],
  [/ipo|penerbitan saham|pendanaan/,'funding'], [/arus kas|cash flow|kas operasi/,'cash'],
  [/ekuitas|equity/,'balance',2], [/aset|assets/,'balance',0], [/utang bank/,'balance',5],
  [/neraca|liabilitas|liabilities|\butang|hutang/,'balance'],
  [/nett?\s*(profit|income)|laba bersih|keuntungan bersih|profitabilitas|\b42([.,]2)?\s*(%|persen)/,'profit'],
  [/laba (tahun|periode|berjalan)|profit for/,'period'], [/laba (operasi|usaha)|operating profit/,'operations'],
  [/laba (kotor|bruto)|gross profit/,'gross'],
  [/layanan|service|pendapatan|revenue/,'services'], [/laba|profit|beban|biaya/,'profit']
];
export function resolveQuestion(input: string, previous?: Selection): Selection | undefined {
  const q = input.toLowerCase().trim().replace(/[?.!]+$/,'');
  if (/\b20(?!25|26)\d\d|\b(q[124]|harga saham|target|prediksi|proyeksi|jumlah pasien|per pasien|jumlah karyawan|ebitda|margin)\b/.test(q)) return;
  const region = regions.findIndex(label => q.includes(label.toLowerCase()));
  if (region >= 0 || /wilayah|daerah|regional|geografis|segmen/.test(q)) {
    const key = /pendapatan|revenue/.test(q) ? 'regionalRevenue' :
      /bersih|nett? profit|berjalan/.test(q) ? 'regionalProfit' :
      previous?.key.startsWith('regional') && !/usaha|operasi/.test(q) ? previous.key : 'regions';
    if (region >= views[key].rows.length) return;
    return {key,focus:Math.max(0,region)};
  }
  if (previous && /^(kenapa|mengapa|apa (saja )?(penyebab|sebab)(nya)?|rinci(an)?(nya)?|lebih detail|jelaskan lagi|yang mana|bagaimana dibanding tahun (lalu|sebelumnya))$/.test(q)) {
    const next = views[previous.key].rows[previous.focus].next;
    return next ? {key:next,focus:views[next].focus} : previous;
  }
  const match = aliases.find(([pattern])=>pattern.test(q));
  if (!match) return;
  const [,key,index] = match;
  const view = views[key];
  if (key==='services' && index===undefined && /tertinggi|terbesar|paling tinggi|paling besar/.test(q) && !/turun|penurunan/.test(q)) {
    const score = (r:Row) => /persen|pertumbuhan|growth/.test(q) ? r.change/r.previous : /naik|kenaikan|tambahan/.test(q) ? r.change : r.current;
    const best = serviceRows.reduce((a,b)=>score(a)>score(b)?a:b);
    return {key,focus:serviceRows.indexOf(best)};
  }
  const exact = view.rows.findIndex(r=>q.includes(r.label.toLowerCase()));
  return {key,focus:index ?? (exact>=0 ? exact : view.focus)};
}
