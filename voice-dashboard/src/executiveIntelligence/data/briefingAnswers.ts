import type {WorldRegion,SnecTopic} from './lasikGlobal.ts';
import { supportsLasikQuestion, matchLasik, lasikStory } from './lasik.ts';
import { views, resolveQuestion, type Selection } from './briefingAnalysis.ts';
import { fmt, matchPeers, peerStory, type PeerSelection } from './briefingPeers.ts';

export type Choice=(Selection | PeerSelection) & {continent?:WorldRegion;snecTopic?:SnecTopic;site?:string;revenue?:boolean;patients?:boolean;eyes?:boolean};
export function isPeer(choice:Choice):choice is PeerSelection {
  return choice.key==='hospitals' || choice.key==='eyes';
}
export function answerFor(question:string,previous?:Choice):Choice|undefined {
  const q=question.toLowerCase().trim().replace(/[?.!]+$/,'');
  if (/mayapada|primaya|emc hospital|sari asih|omni hospital/.test(q)) return;
  if (previous && isPeer(previous) && previous.key==='hospitals' && /^(kenapa|mengapa|apa penyebabnya|buka rincian|lebih detail)$/.test(q)) {
    return previous.metric==='salesGrowth'?{key:'services',focus:2}:{key:'profit',focus:1};
  }
  const lasik=matchLasik(q,previous);
  if(lasik===null)return;
  if(lasik)return supportsLasikQuestion(q,lasik)?lasik:undefined;
  const peer=matchPeers(q,previous);
  const prior=previous && !isPeer(previous) && previous.key in views?previous:undefined;
  if(peer){
    if(/prediksi|target|proyeksi|harga saham|ebitda|pangsa pasar|jumlah pasien|\bq[124]\b|\b20(?!2[3456])\d\d/.test(q)) return;
    if(peer.key==='hospitals' && /202[34]|setahun penuh|tahunan/.test(q)) return;
    if(peer.key==='eyes' && /2026|9m|sembilan bulan/.test(q)) return;
    return peer;
  }
  if(/pesaing|kompetitor|rumah sakit lain|vs\b|versus/.test(q)) return;
  return resolveQuestion(question,prior);
}

// Context for the 9M 2026 filing. Present the effects of recorded items
// separately from operational hypotheses that would need internal data.
const context:Record<string,string>={
  profit:'Laba kotor bertambah hampir 12 miliar rupiah. Namun, beban umum dan administrasi bertambah sekitar 31 miliar. Gaji dan tunjangan menyumbang hampir tiga perempat kenaikan beban itu. Beban keuangan juga bertambah sekitar 6 miliar. Untuk mengetahui apa yang mendorong biaya pegawai, kita perlu memeriksa jumlah pegawai dan perubahan kompensasi.',
  operations:'Tambahan laba kotor belum menutup kenaikan beban umum dan administrasi. Di dalamnya, gaji dan tunjangan naik sekitar 23 miliar rupiah. Untuk melihat di mana penurunan terjadi, kita juga bisa membuka laba usaha per wilayah.',
  period:'Dari laba konsolidasi, sekitar tiga miliar rupiah menjadi bagian pemegang kepentingan nonpengendali. Sisanya sekitar 37 miliar menjadi bagian pemilik induk. Angka terakhir inilah yang kita pakai saat membahas penurunan 42 persen.',
  gross:'Tambahan pendapatan sekitar 15,5 miliar rupiah hanya diikuti kenaikan beban pokok sekitar 3,6 miliar. Jadi, untuk menjelaskan mengapa laba bersih turun, kita perlu menelusuri beban setelah laba kotor.',
  admin:'Gaji dan tunjangan naik dari sekitar 159 menjadi 183 miliar rupiah. Kenaikannya menyumbang hampir tiga perempat tambahan beban administrasi. Laporan belum memisahkan pengaruh jumlah pegawai dari tingkat kompensasi.',
  finance:'Biaya administrasi bank naik dari sekitar 338 juta menjadi 6,4 miliar rupiah. Sebaliknya, bunga utang bank justru sedikit turun. Sebelum menyimpulkan biaya ini akan berulang, kita perlu memeriksa rincian transaksi bank.',
  marketing:'Tambahan biaya promosi sekitar 1,5 miliar rupiah melampaui tambahan biaya iklan. Untuk menilai hasilnya, kita perlu mengaitkan biaya tiap kampanye dengan pasien yang akhirnya menjalani tindakan.',
  cost:'Beban pokok hanya naik sekitar 3,6 miliar rupiah, sementara pendapatan bertambah sekitar 15,5 miliar. Karena itu laba kotor tetap tumbuh. Kenaikan gaji langsung di sini tercatat terpisah dari gaji administrasi.',
  services:'Penurunan LASIK sekitar 12,7 miliar rupiah hampir mengimbangi seluruh tambahan pendapatan poliklinik. Bedah dan farmasi ikut menopang pertumbuhan. Untuk memisahkan pengaruh jumlah tindakan dari tarif, kita perlu melihat data per klinik.',
  regions:'Laba usaha Jawa berkurang sekitar 16 miliar rupiah meski pendapatannya bertambah. Di Sulawesi, kerugian mengecil. Untuk menjelaskan selisih grup, kita juga perlu memperhitungkan eliminasi transaksi antarsatuan usaha.',
  regionalRevenue:'Jawa memberi tambahan terbesar dalam rupiah. Bila dilihat dari persentasenya, Bali tumbuh lebih cepat karena berangkat dari basis pendapatan yang lebih kecil.',
  regionalProfit:'Penurunan di Jawa sekitar 18 miliar rupiah. Perubahan eliminasi juga menekan hasil grup. Angka ini masih mencakup bagian pemegang kepentingan nonpengendali.',
  balance:'Pinjaman bank yang jatuh tempo dalam setahun turun dari sekitar 261 menjadi 10 miliar rupiah. Kewajiban jangka pendek pun berkurang. Perlu diingat, perbandingannya memakai posisi akhir Desember 2025.',
  cash:'Penerimaan pelanggan bertambah sekitar 19 miliar rupiah. Pada saat yang sama, pembayaran kepada dokter, pemasok, dan pihak lain naik hampir 67 miliar. Laporan menggabungkan pembayaran tersebut sehingga kita belum bisa menunjuk satu pihak sebagai penyebab.',
  funding:'Penerbitan saham baru menghasilkan kas sekitar 376 miliar rupiah. Pada periode yang sama, pembayaran utang bank mencapai sekitar 476 miliar. Laporan arus kas memperlihatkan kedua transaksi itu, tetapi tidak menelusuri setiap rupiah hasil penerbitan saham.',
};
export function narrate(choice:Choice,question="") {
  if(choice.key==='lasikPeers'&&choice.eyes)return 'Jumlah mata yang dioperasi dibandingkan untuk periode yang sama.';
  if(choice.key==='lasikPeers'&&choice.patients)return 'Jumlah pasien unik per fasilitas dibandingkan dengan periode yang sama tahun lalu.';
  if(choice.key==='lasikPeers')return lasikStory(choice.focus,undefined,choice.site,choice.revenue,choice.continent,choice.snecTopic);
  if(isPeer(choice)) return peerStory(choice);
  const view=views[choice.key], selected=view.rows[choice.focus];
  if(choice.key==='services' && choice.focus===view.focus && !/lasik|lasig|lasic/i.test(question)) {
    return 'Pendapatan JEC naik 2,2 persen. '+context.services;
  }
  const r=choice.focus===view.focus && choice.key!=='services' ? (view.total??selected) : selected;
  const delta=Math.abs(r.change);
  const value=delta>=1000?fmt(delta/1000)+' miliar':delta+' juta';
  const change=r.change<0?'turun':'naik';
  const move=r.previous>0 && r.current>=0?fmt(100*delta/r.previous)+' persen':'';
  const lead=r.label+' '+change+' '+(move || value+' rupiah')+'. ';
  if(choice.focus!==view.focus) {
    const before=fmt(Math.abs(r.previous)/1000), after=fmt(Math.abs(r.current)/1000);
    const pair=r.previous<0 && r.current<0?'Kerugian berubah dari '+before+' menjadi '+after+' miliar rupiah. ':
      r.current>=0 && r.previous>=0?'Nilainya berubah dari '+before+' menjadi '+after+' miliar rupiah. ':'';
    return lead+pair+view.insight+' '+(view.caution??'');
  }
  return lead+context[choice.key];
}
