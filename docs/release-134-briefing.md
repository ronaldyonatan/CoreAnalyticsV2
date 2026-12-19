# Executive Briefing 1.3.4

## Dari Terminal Mac

Pastikan Docker Desktop berjalan. Gunakan direktori proyek beserta dua image yang sudah dibangun dan `scripts/images-134-briefing.lock`. Jangan menjalankan pembersihan image sebelum rilis.

```bash
cd /Users/ronaldyonatan/CoreAnalyticsV2
bash scripts/deploy-production-134-briefing.sh --check
bash scripts/deploy-production-134-briefing.sh --preflight
```

`--check` hanya menguji image AMD64 lokal, parser, versi, kedua rute JSON serta JS dan CSS di Nginx. `--preflight` menggunakan SSH ke server yang sama dengan rilis Menu Access, menyalin skrip sementara, mengisi cache Docker bila perlu lalu menguji Compose, API, akses keluar dan kedua berkas JSON dengan container sementara. Tidak mengganti layanan aktif. Preflight mengharuskan keempat laporan BEI tervalidasi dan setidaknya satu situs LASIK dapat dibaca. Sumber LASIK bisa terbaca tanpa memuat angka yang sesuai.

Lanjutkan setelah muncul **Preflight Executive Briefing lulus**. Gunakan waktu dengan trafik rendah karena frontend dan proxy API dimulai ulang sesaat. Pastikan sesi registry Docker server masih dapat melakukan push dan pull untuk repositori voice-dashboard dan studio-worker.

```bash
bash scripts/deploy-production-134-briefing.sh --deploy
```

Tahap ini mengulang pemeriksaan, mengirim image ke registry, memverifikasi digest, membuat cadangan konfigurasi di server, memasang overlay dan menjalankan kedua worker serta frontend. Tunggu hingga **Deploy Executive Briefing 1.3.4 berhasil**. Pemeriksaan menunggu waktu publikasi baru dari kedua worker dan respons autentikasi API. Simpan baris perintah rollback yang dicetak di akhir.

```bash
bash scripts/deploy-production-134-briefing.sh --status
```

Jika SSH terputus, periksa status dahulu. Jika baseline berbeda, cocokkan versi aktif dengan rilis sebelumnya. Skrip ini hanya menerima dashboard Menu Access 03a716fdb8fd dan API 81e2d7839ddd atau pasangan yang sudah diperbarui oleh paket ini. Preflight Menu Access saja belum mengaktifkan rilis itu.

## Cek fungsi

1. Buka ulang dashboard dengan ⌘ + Shift + R. Pilih Executive Briefing dan lihat periode, waktu dan status keempat emiten di tombol BEI.
2. Usai presentasi coba pertanyaan teks “Kenapa net profit turun 42%?” untuk periode 9M 2026. Coba “Cora, bandingkan dengan pesaing” di Chrome dengan izin mikrofon. Periksa diagram, angka, narasi, tombol kanan di layar penuh dan navigasi kembali.
3. Periksa Pesaing LASIK, tarif per kota, Global, Pendapatan LASIK dan Pasien LASIK. Akses Daily Tracking tetap memerlukan izin Data Studio dan satu DailyTrackingQuery berstatus READY. Tidak ada akun khusus atau kredensial aplikasi di worker. Uji juga akun tanpa izin dataset. Periksa pesan akses dan pastikan rincian internal tidak terbuka.
4. Lihat Sumber publik untuk mengetahui situs yang gagal dan waktu pemeriksaan. Ketersediaan situs tidak menjamin tersedianya pasangan data per periode. Referensi tarif, global dan catatan manual tidak disinkronkan otomatis.

## Operasi dan pemulihan

- Versi aplikasi tetap 1.3.4. Image dashboard berisi build frontend penuh dari workspace, termasuk tampilan login saat ini. Image sinkronisasi menggunakan tag terpisah di repositori studio-worker. Layanan studio-worker aplikasi, voice-auth, scheduler, PostgreSQL, Parquet dan OSS tidak diganti.
- Dua layanan baru menggunakan jaringan Compose terpisah dengan DNS dan HTTPS keluar. `briefing-sync` memeriksa IDX setiap enam jam. `briefing-lasik` memeriksa delapan situs terpilih setiap 12 jam. Hanya data publik berada di `/var/lib/coreanalytics/briefing` milik UID 65532. Nginx hanya menyajikan `/briefing-data/idx.json` dan `/briefing-data/lasik.json` dari volume baca-saja. Jangan simpan data internal di sana.
- Server menggunakan `docker-compose.briefing.prod.json` melalui `scripts/compose-native.sh`. Pertahankan overlay dan flag build `VITE_BRIEFING_DATA=enabled` pada pembaruan frontend berikutnya.
- Jika verifikasi setelah pergantian gagal, skrip mencoba mengembalikan konfigurasi sebelumnya. Untuk mengembalikan rilis yang sudah sukses, jalankan perintah `--rollback` dengan direktori cadangan persis seperti di output deploy. Perintah menolak konfigurasi yang sudah berubah. Dua worker dihentikan dan frontend lama dijalankan kembali. Riwayat JSON, cadangan serta image di cache dan registry tetap tersedia. Jalankan `--status` untuk memeriksa hasil.
- Jika perlu membangun ulang di Mac, gunakan `python3 -B scripts/build-production-134-briefing.py` dengan image dasar yang ditentukan dalam proyek. Proses ini memperbarui lock dan dapat menghasilkan tag baru. Simpan lock saat deploy bersama cadangan agar dapat menggunakan rollback dari paket yang sama.
