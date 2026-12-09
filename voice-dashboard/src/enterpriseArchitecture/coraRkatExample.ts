import type { Activity } from './model';

export const coraRkatExample: Activity = {
  id: 'demo-it-cora-2027',
  year: 2027,
  entity: 'div-IT',
  name: '[Contoh] CoRa · Otomasi pelaporan eksekutif',
  pic: 'Contoh · Koordinator Pengembangan IT',
  ownerDivision: 'IT',
  kpi: '',
  perspective: '',
  target: 'Percepat penyusunan briefing bulanan dari 4 jam menjadi 1 jam per siklus. Siapkan tiga dashboard untuk pilot dengan 30 pengguna.',
  notes: 'CoRa menyiapkan satu ringkasan kinerja untuk rapat direksi. Usulan uji coba 2027 mencakup kinerja grup, aktivitas layanan, dan komposisi pendapatan. Keberhasilannya dinilai dari waktu penyiapan bahan rapat dan masukan peserta sebelum direksi meninjau kelanjutan program.',
  notesHtml: `
    <div data-layout="briefing-slide">
      <div data-layout="briefing-cover">
        <div>
          <p><strong>COREANALYTICS · USULAN RKAT 2027 / DIVISI IT</strong></p>
          <h2>CoRa untuk rapat direksi</h2>
          <p>Satu ringkasan untuk melihat kinerja, memahami perubahan penting, dan menentukan tindak lanjut.</p>
        </div>
        <div data-layout="briefing-orb"></div>
      </div>
      <div data-layout="metrics">
        <div><h3>4 → 1 jam</h3><p>Target penyiapan bahan rapat</p></div>
        <div><h3>3 sudut pandang</h3><p>Kinerja, layanan, pendapatan</p></div>
        <div><h3>30 peserta</h3><p>Usulan uji coba lintas divisi</p></div>
      </div>
      <p>Contoh usulan RKAT. Angka merupakan target dan estimasi perencanaan.</p>
    </div>
    <hr data-slide-break>
    <div data-layout="briefing-slide">
      <p><strong>MANFAAT UNTUK DIREKSI</strong></p>
      <h2>Lebih banyak waktu untuk membahas keputusan</h2>
      <div data-layout="briefing-path">
        <div><strong>01</strong><h3>Lihat posisi</h3><p>Mulai dari satu ringkasan pencapaian dibanding target.</p></div>
        <div><strong>02</strong><h3>Pahami perubahan</h3><p>Ketahui cabang, layanan, atau sumber pendapatan yang perlu dibahas.</p></div>
        <div><strong>03</strong><h3>Tentukan prioritas</h3><p>Bahas perubahan yang paling berdampak pada periode ini.</p></div>
        <div><strong>04</strong><h3>Sepakati tindakan</h3><p>Tentukan penanggung jawab dan waktu peninjauan berikutnya.</p></div>
      </div>
      <div data-layout="callout"><p>Finance dan Operasional meninjau angka yang akan dipakai dalam rapat.</p></div>
    </div>
    <hr data-slide-break>
    <div data-layout="briefing-slide">
      <p><strong>CONTOH PEMAPARAN</strong></p>
      <h2>Tiga pertanyaan untuk membuka rapat</h2>
      <div data-layout="metrics">
        <div><h3>Kinerja grup</h3><p>Apakah kita berada di jalur untuk mencapai target? Cabang mana yang perlu perhatian?</p></div>
        <div><h3>Aktivitas layanan</h3><p>Di mana jumlah kunjungan berubah, dan kapan perubahan itu mulai terlihat?</p></div>
        <div><h3>Komposisi pendapatan</h3><p>Bagaimana porsi pendapatan pasien pribadi, mitra perusahaan, dan BPJS berubah?</p></div>
      </div>
      <div data-layout="callout">
        <p><strong>Contoh arahan ke CoRa</strong></p>
        <p>“Tampilkan kinerja bulan ini, perubahan terbesar, dan hal yang perlu kita bahas.”</p>
      </div>
    </div>
    <hr data-slide-break>
    <div data-layout="briefing-slide">
      <p><strong>UJI COBA TERBATAS · FEBRUARI–DESEMBER 2027</strong></p>
      <h2>Dari persiapan sampai evaluasi</h2>
      <div data-layout="briefing-path">
        <div><strong>FEB–MAR</strong><h3>Sepakati isi laporan</h3><p>IT dan Finance menentukan ukuran kinerja yang diperlukan direksi.</p></div>
        <div><strong>APR–JUN</strong><h3>Siapkan bahan rapat</h3><p>IT menyiapkan tiga tampilan kinerja dan memeriksa kesesuaian angkanya.</p></div>
        <div><strong>JUL–SEP</strong><h3>Uji dalam rapat</h3><p>IT dan Operasional mengundang 30 peserta lintas divisi untuk mencoba CoRa.</p></div>
        <div><strong>OKT–DES</strong><h3>Tinjau hasil</h3><p>IT menyelesaikan perbaikan. HC mendampingi pengguna dan menyiapkan panduan.</p></div>
      </div>
      <p><strong>Penanggung jawab</strong> · Koordinator Pengembangan IT</p>
    </div>
    <hr data-slide-break>
    <div data-layout="briefing-slide">
      <p><strong>KEPUTUSAN YANG DIMINTA</strong></p>
      <h2>Persetujuan uji coba senilai Rp 135 juta</h2>
      <div data-layout="columns">
        <div>
          <h3>Rincian usulan</h3>
          <table>
            <thead><tr><th>Kebutuhan</th><th>Rp juta</th></tr></thead>
            <tbody>
              <tr><td>Sarana uji coba dan pemantauan</td><td style="text-align:right">60</td></tr>
              <tr><td>Pemeriksaan laporan dan akses pengguna</td><td style="text-align:right">45</td></tr>
              <tr><td>Pelatihan dan panduan</td><td style="text-align:right">30</td></tr>
            </tbody>
          </table>
        </div>
        <div>
          <h3>Apa yang akan dilaporkan kembali?</h3>
          <p>Waktu persiapan bahan rapat dibanding target 1 jam, hasil pemeriksaan angka, dan masukan dari 30 peserta.</p>
          <p>IT menyampaikan hasilnya kepada direksi pada Desember 2027.</p>
        </div>
      </div>
      <div data-layout="callout"><p><strong>Keputusan perluasan</strong> dibahas setelah hasil uji coba ditinjau.</p></div>
    </div>
  `,
  outcomeChange: 'process',
  suggestedPerspective: 'Internal Process',
  outcomeMeasure: 'Waktu penyusunan satu executive briefing bulanan',
  outcomeBaseline: '4',
  outcomeTarget: '1',
  outcomeUnit: 'jam per siklus',
  outcomeDate: '2027-12-15',
  patientTarget: null,
  revenueTarget: null,
  data: 'Agregat BEAM yang sudah disetujui per periode, cabang, kanal, dan penjamin. Siapkan kamus KPI, log pemutakhiran dataset, waktu penyusunan briefing, dan daftar akses peserta pilot.',
  startDate: '2027-02-01',
  endDate: '2027-12-15',
  from: 2,
  to: 12,
  volume: 0,
  price: 0,
  cost: 0,
  roles: [
    { department: 'Finance', pic: '', description: 'Tetapkan definisi revenue dan rekonsiliasi angka per periode.', dueDate: '2027-03-31' },
    { department: 'Operational', pic: '', description: 'Validasi Daily Tracking dan koordinasikan pengguna pilot.', dueDate: '2027-09-30' },
    { department: 'HC', pic: '', description: 'Koordinasikan pelatihan, panduan, dan umpan balik pengguna.', dueDate: '2027-11-30' },
  ],
  budget: [
    { id: 'demo-cora-infra-27', name: 'Infrastruktur pilot dan observabilitas', category: 'Operasional', month: 4, amount: 60, coa: '', kind: 'expense', service: 4, life: 12, dueDate: '2027-04-15', description: 'Lingkungan uji, penyimpanan, dan pemantauan pemutakhiran data.' },
    { id: 'demo-cora-testing-27', name: 'Uji integrasi dan kontrol akses', category: 'Operasional', month: 7, amount: 45, coa: '', kind: 'expense', service: 7, life: 12, dueDate: '2027-07-15', description: 'Validasi sumber, rekonsiliasi dashboard, dan uji peran peserta pilot.' },
    { id: 'demo-cora-training-27', name: 'Pelatihan dan dokumentasi', category: 'Operasional', month: 10, amount: 30, coa: '', kind: 'expense', service: 10, life: 12, dueDate: '2027-10-15', description: 'Materi pelatihan, sesi penggunaan, dan panduan operasional.' },
  ],
};

export function refreshCoraExampleNarrative(activity: Activity): Activity {
  const html = activity.notesHtml;
  // Fingerprints of the two released demo narratives. Preserve user-edited HTML.
  if (activity.id !== coraRkatExample.id || !html || ![4068, 4678].includes(html.length)) return activity;
  let fingerprint = 2166136261;
  for (let index = 0; index < html.length; index++) {
    fingerprint = Math.imul(fingerprint ^ html.charCodeAt(index), 16777619) >>> 0;
  }
  if (fingerprint !== 571520713 && fingerprint !== 139873743) return activity;
  const previousSummary = 'Pengembangan CoRa untuk mempercepat pelaporan eksekutif melalui Company Performance, Daily Tracking, dan Revenue Composition. Pilot mencakup integrasi sumber data, validasi angka, akses berbasis peran, pelatihan pengguna, dan evaluasi waktu penyusunan briefing. Target, jadwal, dan anggaran pada contoh ini merupakan asumsi simulasi.';
  return {
    ...activity,
    notesHtml: coraRkatExample.notesHtml,
    notes: activity.notes === previousSummary ? coraRkatExample.notes : activity.notes,
  };
}
