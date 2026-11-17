# Uji Docker lokal CoreAnalytics 1.1.0

Konfigurasi `docker-compose.local-test.yml` menjalankan frontend dan backend secara terpisah dari container CoreAnalytics yang sudah ada. Ini adalah uji aplikasi, belum paket lengkap worker, scheduler, Spark, atau Parquet reader. Konfigurasi memakai `voice-auth-backend/.env` yang ada; pastikan BEAM dan database yang dituju memang lingkungan uji. Kredensial tidak dimasukkan ke image.

Dari direktori project:

```sh
docker compose -f docker-compose.local-test.yml build
docker compose -f docker-compose.local-test.yml up -d
```

Buka http://localhost:18081. Periksa status dengan `docker compose -f docker-compose.local-test.yml ps` dan log dengan `docker compose -f docker-compose.local-test.yml logs --tail=100`. Jangan bagikan log yang mengandung kredensial atau data pribadi.

```sh
docker compose -f docker-compose.local-test.yml down
```

Port 18081 hanya terbuka pada localhost. Volume profil suara uji terpisah dari container sebelumnya, sehingga profil lokal lama tidak otomatis tersedia. Perintah `down` tidak menghapus volume.

**Data Studio:** URL dan file token Parquet reader di `.env` yang menunjuk ke localhost atau path Mac tidak otomatis dapat digunakan di dalam container. Konfigurasi akses reader, shared storage, worker dan scheduler perlu diverifikasi dan disiapkan terpisah sebelum menguji ingest atau pipeline. Menyalakan worker/scheduler bisa memproses antrean dan jadwal yang sudah ada; jangan menyalakannya tanpa meninjau target lingkungan dan antrean. Mode SQL Query DEV juga bergantung pada konfigurasi backend dan worker yang sesuai.

Ini hanya membangun image lokal `coreanalytics-local/voice-auth:1.1.0` dan `coreanalytics-local/voice-dashboard:1.1.0`; tidak ada push ke registry. Dockerfile saat ini menggunakan `linux/amd64`, sehingga build di Mac Apple Silicon dapat berjalan melalui emulasi dan memakan waktu.
