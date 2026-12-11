# Vibe Code

Antarmuka chat buatan sendiri sebagai pengganti tampilan terminal **Claude Code**. Mesin di belakangnya adalah **Claude Agent SDK**, sedangkan model AI disalurkan lewat **9Router** (proxy lokal). Tujuannya: mengobrol dengan asisten kode di aplikasi yang nyaman, dan asisten itu dapat membaca serta mengerjakan proyek di komputer sendiri.

> **Status:** proyek pribadi yang masih dalam pengembangan.

## Cara kerja

```
Anda mengetik di tampilan React
        ↓ WebSocket (/ws)
server.mjs (Express + ws)
        ↓
Claude Agent SDK
        ↓
9Router (proxy lokal, localhost:20128)
        ↓
Provider model (misalnya Kiro)
```

Jawaban dikirim kembali secara bertahap (streaming), sehingga tampil sedikit demi sedikit seperti di aplikasi chat AI pada umumnya.

## Fitur

- Percakapan dengan respons AI yang dikirim secara streaming.
- Tampilan respons Markdown, termasuk tabel, daftar, tautan, dan blok kode dengan pewarnaan sintaks.
- Riwayat sesi lokal per proyek di folder `.vibe`, termasuk melanjutkan sesi sebelumnya dan memulai sesi baru.
- Pemilihan model dari daftar yang dikonfigurasi di lingkungan Claude atau daftar cadangan di backend.
- Pengaturan tingkat effort (`low`, `medium`, `high`) per permintaan.
- Lampiran hingga 5 file, maksimum 10 MB per file; gambar PNG, JPEG, GIF, dan WebP dikirim sebagai gambar, sedangkan file lain tersedia untuk dibaca asisten.
- Persetujuan pengguna sebelum alat asisten dijalankan, dengan pilihan izinkan atau tolak.
- Kartu aktivitas alat dan ringkasan perubahan untuk alat baca/tulis/edit.
- Perintah chat: `/help`, `/new`, `/clear`, `/effort`, `/resume`, `/model`, `/project`, dan `/memory`.
- Mengganti folder kerja proyek dari antarmuka.
- Tema gelap dan tampilan yang dapat digunakan di jendela aplikasi.
- Skrip `start.mjs` untuk menyalakan backend, frontend, dan 9Router (bila belum aktif) dalam satu langkah.

> Catatan: backend saat ini membatasi alat yang diizinkan ke `Read`, `Glob`, dan `Grep`. Tindakan lain yang diminta SDK akan memerlukan persetujuan melalui antarmuka; periksa setiap permintaan sebelum menyetujuinya.

## Roadmap: pekerjaan terjadwal

> **Status: antarmuka, penyimpanan jadwal di server, penjalanan pekerjaan, dan pengelola latar belakang Windows sudah ada dan perlu diuji di Windows. Kebijakan izin tanpa pengawasan dan jadwal berulang belum.**

Tujuannya adalah menjalankan pekerjaan proyek pada waktu yang ditentukan pengguna, sambil menjaga Vibe-App dan 9Router tetap siap di background. Ketika jadwal tiba, jendela Vibe-App dibuka agar pekerjaan terlihat dan berjalan seperti penggunaan biasa. Setelah pekerjaan selesai, jendelanya ditutup kembali, tetapi proses background tetap aktif untuk jadwal berikutnya.

### Alur fungsional yang diminta (desain UI belum disetujui)

1. Pengguna mengetik `/jadwalkan` di chat.
2. Vibe-App menampilkan card daftar pekerjaan terjadwal. Jika daftar kosong, tampilkan **“Tidak ada pekerjaan yang dijadwalkan”** dan tombol **Buat pekerjaan** di bawahnya.
3. Tombol **Buat pekerjaan** membuka formulir dengan kolom judul, deskripsi pekerjaan, tanggal, dan waktu. **Simpan** menyimpan pekerjaan; **Hapus** pada formulir yang belum disimpan mengosongkan semua isian.
4. Setelah disimpan, antarmuka kembali ke card daftar dan menampilkan pekerjaan yang baru dibuat.
5. Setiap pekerjaan di daftar menyediakan tindakan **Lihat**, **Edit**, dan **Hapus**. **Hapus** dari daftar menghapus pekerjaan terjadwal tersebut.

### Alur background yang direncanakan

1. Komponen background Vibe-App tetap berjalan saat pengguna masuk ke Windows dan memastikan 9Router tersedia.
2. Pada waktu jadwal, Vibe-App membuka jendela dan menjalankan tugas yang telah disimpan.
3. Setelah agent selesai, Vibe-App menyimpan hasil/status pekerjaan, memberi tahu pengguna, lalu menutup jendela.
4. Proses background dan 9Router tidak dihentikan; keduanya tetap menunggu jadwal selanjutnya.

### Tahapan implementasi yang diusulkan

- [x] **Rancangan antarmuka:** disetujui alur `/jadwalkan`, daftar pekerjaan kosong dengan tombol **Buat pekerjaan**, formulir judul/deskripsi/tanggal/waktu, simpan kembali ke daftar, serta tindakan **Lihat**, **Edit**, dan **Hapus**.
- [ ] **Rancang ulang antarmuka scheduling:** desain prototipe yang sekarang belum disetujui sebagai hasil akhir. Minta AI/desainer lain mengerjakan desain baru sebelum mengubah UI lagi.
- [ ] **Implementasikan desain scheduling yang disetujui:** perintah `/jadwalkan`, daftar, formulir buat/edit, detail pekerjaan, dan hapus. Prototipe UI saat ini menyimpan data di browser, tetapi belum dianggap selesai dan belum menjalankan pekerjaan otomatis.
- [ ] **Tinjau rancangan background dan batasan:** pastikan perilaku startup, background, jadwal, dan penutupan jendela sesuai kebutuhan; tentukan perilaku saat laptop tidur atau mati ketika jadwal tiba.
- [ ] **Periksa proses saat ini:** dokumentasikan cara `start.mjs` memulai backend, antarmuka, dan 9Router, serta bagaimana proses-proses tersebut dapat dikelola tanpa terminal.
- [ ] **Rancang pengelola background Windows:** tentukan cara memulai saat pengguna login, menjaga satu instance, memeriksa status, dan keluar dengan aman. Pembuatan `.exe` bukan prasyarat mutlak untuk prototipe, tetapi opsi distribusi perlu diputuskan terpisah.
- [ ] **Rancang dan buat pengelolaan jadwal:** menyimpan, mengubah, menonaktifkan, dan menghapus jadwal; tentukan zona waktu, jadwal berulang, dan pemulihan setelah laptop kembali aktif.
- [ ] **Jalankan tugas pada waktunya:** buka jendela Vibe-App, muat prompt dan proyek yang dipilih, serta tampilkan status pekerjaan dan log hasil.
- [ ] **Tentukan kebijakan izin dan kegagalan:** pekerjaan terjadwal dapat memerlukan persetujuan interaktif. Tentukan kapan tugas menunggu pengguna, kapan harus berhenti, dan bagaimana menangani 9Router yang tidak tersedia atau pekerjaan yang gagal.
- [ ] **Tutup jendela setelah selesai:** hanya tutup tampilan tugas terjadwal; jangan hentikan pengelola background atau 9Router. Jika pengguna sedang memakai Vibe-App, jangan menutup jendela penggunaan aktif secara tak terduga.
- [ ] **Uji skenario Windows:** login/logout, restart, laptop tidur/bangun, jadwal terlewat, aplikasi sudah terbuka, tugas gagal, dan beberapa jadwal berdekatan.

### Keputusan yang masih perlu disepakati

- Apakah jadwal yang terlewat saat laptop tidur/mati dijalankan begitu komputer aktif kembali atau dilewati?
- Apakah tugas terjadwal selalu membuka jendela, termasuk ketika Vibe-App sudah terbuka?
- Jika pekerjaan membutuhkan izin yang belum diberikan, apakah tugas menunggu interaksi, berhenti, atau memakai kebijakan terbatas yang ditentukan pengguna sebelumnya?
- Apakah background dimulai hanya setelah pengguna mengaktifkan opsi **Jalankan saat masuk Windows**?
- Notifikasi apa yang diinginkan saat tugas dimulai, selesai, atau gagal?

### Mode latar belakang (Windows)

Agar komputer tidak terbebani, yang hidup terus hanyalah **penjaga jadwal** kecil (`latar.mjs`) yang membaca registry proyek di `~/.vibe-app/proyek-jadwal.json`, lalu memeriksa `.vibe/jadwal.json` di setiap proyek terdaftar setiap 10 detik. Daftar pada antarmuka hanya menampilkan proyek aktif. Pekerjaan yang jatuh tempo dari beberapa proyek masuk antrean global dan dijalankan satu per satu; antrean bertahan sampai 24 jam agar pekerjaan berikutnya tidak gagal hanya karena pekerjaan sebelumnya sedang berjalan. Vibe-App dan 9Router tidak menyala sepanjang hari:

| Kondisi | Yang menyala |
| --- | --- |
| Tidak ada pekerjaan mendatang | Tidak ada (semuanya mati, penyalaan otomatis saat login dicabut) |
| Ada pekerjaan, belum waktunya | Hanya penjaga |
| 1 menit sebelum waktunya | Penjaga menyalakan 9Router dan server; server membuka jendela layar penuh dan mengerjakan pekerjaannya |
| Pekerjaan selesai | Jendela ditutup. Bila masih ada pekerjaan nanti: server dan 9Router **ditidurkan** (penjaga tetap). Bila tidak ada lagi: semuanya mati |

Penjaga menyala otomatis saat Anda **membuat pekerjaan terjadwal** (dan setiap login Windows selama masih ada pekerjaan mendatang). Server yang Anda nyalakan sendiri lewat `vibe-app` tidak ikut dimatikan, dan selama jendela Vibe-App Anda terbuka, tidak ada yang ditidurkan.

```bash
npm run build --prefix client     # jendela otomatis membuka http://localhost:3000, yang menyajikan client/dist
node latar.mjs status             # lihat kondisi penjaga, server, 9Router, dan jumlah pekerjaan mendatang
node latar.mjs buka               # buka tampilan Vibe-App (menyalakan server dan 9Router bila belum aktif)
node latar.mjs tidur              # matikan server dan 9Router, penjaga tetap hidup
node latar.mjs matikan            # lepas + hentikan semuanya
node latar.mjs pasang | lepas     # nyalakan penjaga + daftar login Windows | batalkan pendaftaran
```

Proses latar belakang tidak mewarisi variabel yang Anda atur di jendela terminal. Tanpa `ANTHROPIC_BASE_URL`, permintaan asisten tidak lewat 9Router dan pekerjaan terjadwal gagal dengan galat seperti "There's an issue with the selected model (Vibe_Code)". Cara termudah: di terminal yang variabelnya sudah diatur (sesuai bagian Konfigurasi), jalankan sekali:

```powershell
node latar.mjs pasang
```

Perintah ini menyimpan `ANTHROPIC_BASE_URL` dan `ANTHROPIC_AUTH_TOKEN` ke `~/.vibe-app/env.json` (hanya di komputer ini, tidak pernah dihapus otomatis), dan server membacanya bila variabelnya belum diatur. Membuat pekerjaan dari sesi yang variabelnya sudah ada juga menyimpannya otomatis. Bila token berganti, jalankan `pasang` lagi dari terminal yang variabelnya baru. Cara lain: `setx ANTHROPIC_BASE_URL ...` dan `setx ANTHROPIC_AUTH_TOKEN ...` lalu login ulang.

Catatan 9Router:

- 9Router dinyalakan dengan `--tray --skip-update` (mode latar belakang resmi 9Router, sama dengan pilihan "Hide to Tray"), **bukan** perintah `9router` biasa, karena yang biasa menampilkan menu interaktif dan membuka terminal. Ikon 9Router muncul di tray selama menyala.
- Lokasi `cli.js` 9Router dicari di `%APPDATA%\npm\node_modules\9router\cli.js`, lalu lewat `npm root -g`. Bila di tempat lain, atur variabel lingkungan `VIBE_9ROUTER_CLI` ke jalur `cli.js` tersebut.
- Memilih "Hide to Tray" di menu 9Router mendaftarkan penyalaan otomatis 9Router sendiri saat Windows menyala. Bila Anda pernah memilihnya, nonaktifkan di Pengaturan Windows → Aplikasi → Aplikasi startup agar 9Router tidak menyala terus.

Log ada di `~/.vibe-app/latar.log`. Pekerjaan terjadwal selalu berjalan dengan semua izin alat aktif otomatis. Aturan waktu dijelaskan di bagian berikut. Izin ini milik sesi jadwal sendiri dan terpisah dari tombol **Izinkan Semua** (logo Claude Code) di sesi biasa, jadi tidak ikut berubah bila tombol itu mati.

### Jadwal per proyek dan antrean lintas proyek

- **Data per proyek.** Daftar dan status pekerjaan ada di `<proyek>/.vibe/jadwal.json`; riwayat tiap pekerjaan di `<proyek>/.vibe/jadwal-sesi/`. Antarmuka hanya menampilkan jadwal proyek yang sedang dibuka.
- **Registry.** `~/.vibe-app/proyek-jadwal.json` mencatat proyek mana saja yang punya jadwal, supaya penjaga bisa menemukannya. Folder yang sudah dihapus atau dipindah dilewati dan tidak menghalangi proyek lain.
- **Satu pekerjaan sekaligus.** Pekerjaan yang jatuh tempo dari proyek mana pun masuk antrean global. Klaim atomik di `~/.vibe-app/jadwal-berjalan.json` menjamin hanya satu pekerjaan berjalan di seluruh proyek; yang lain tetap `antre`, lalu otomatis diambil setelah yang berjalan selesai, termasuk lintas proyek.
- **Server biasa tidak berpindah proyek.** Pekerjaan berjalan di konteks proyek miliknya sendiri. Proyek yang sedang Anda pakai di sesi biasa tidak berubah, dan setelah pekerjaan selesai tampilan kembali ke proyek itu lewat **Kembali ke sesi biasa**.
- **Aturan waktu (satu kontrak, di `jadwal-store.mjs`).**
  - `menunggu` yang baru terdeteksi lebih dari 2 menit setelah waktunya menjadi `terlewat`: komputer mati/tidur atau Vibe-App tidak aktif.
  - Pekerjaan yang sudah `antre` tidak terlewat karena menunggu giliran pekerjaan lain; ia baru kedaluwarsa (`terlewat`) setelah 24 jam di antrean.
  - `berjalan` tanpa proses pemilik yang masih hidup (klaim tanpa denyut selama 90 detik atau prosesnya mati) ditandai `gagal` dengan catatan "Terputus". Server yang sekadar membuka sebuah proyek tidak mengubah status itu.
- **Penulisan aman.** Setiap perubahan dikunci lintas proses (server dan penjaga bisa menulis bersamaan), ditulis atomik dengan pengulangan bila Windows sedang mengunci berkas, dan berkas yang rusak dicadangkan ke `jadwal.json.rusak-<waktu>`. Pesan galat asli dicatat di catatan pekerjaan.
- **Migrasi.** Jadwal dari `~/.vibe-app/jadwal.json` (format global lama) disalin ke proyek pemiliknya sekali saja (penanda `.vibe/jadwal-migrasi.json`), tanpa menggandakan ID dan tanpa menghapus berkas lama; cadangan dibuat di `jadwal.json.bak`.

Tes otomatis (folder sementara, tidak menyentuh data Anda): `npm test`.

### Sesi pekerjaan terjadwal

- Tombol **Izinkan Semua** di sesi biasa tidak memengaruhi pekerjaan terjadwal, dan pekerjaan terjadwal tidak mengubah tombol itu. Selama sesi jadwal tampil, tombolnya terlihat aktif dan tidak bisa dimatikan; setelah kembali ke sesi biasa, tombolnya kembali seperti semula.
- Kolom pesan disembunyikan di sesi jadwal. Sebagai gantinya ada bilah dengan tombol **Berhenti** (saat berjalan), **Daftar jadwal**, dan **Kembali ke sesi biasa**.
- Pada pekerjaan yang sudah berhasil atau gagal, tombol **Lihat** menampilkan riwayat percakapan pekerjaan itu di area chat. **Tutup riwayat** mengembalikan tampilan semula.
- Sesi pekerjaan terjadwal tidak muncul di daftar `/resume` dan tidak dianggap sebagai sesi terakhir. Riwayatnya disimpan terpisah di `.vibe/jadwal-sesi/` pada proyek terkait (bukan di `.vibe/riwayat/` milik sesi biasa) dan ikut terhapus saat pekerjaannya dihapus. Riwayat pekerjaan lama yang sudah ada di `.vibe/riwayat/` tetap bisa dilihat.

### Penyimpanan sesi

Vibe Code menyimpan metadata sesi dan riwayat tampilan di folder `.vibe` pada folder proyek aktif. Riwayat ini dipakai untuk menampilkan kembali pesan dan kartu alat; kelanjutan percakapan agen menggunakan ID sesi Claude Agent SDK. Lampiran yang diunggah disimpan di `.vibe/uploads`.

Fitur yang belum tersedia tidak dicantumkan sebagai fitur aktif. Contohnya, tombol **Izinkan Selalu**, SQLite, dan pengeditan pesan yang telah dikirim belum diimplementasikan.

## Commands

| Perintah | Fungsi |
| --- | --- |
| `/help` | Menampilkan daftar perintah |
| `/new` atau `/clear` | Memulai sesi baru; sesi lama tetap tersimpan |
| `/effort [low\|medium\|high]` | Melihat atau mengganti tingkat effort |
| `/resume` | Memilih sesi lama untuk dilanjutkan |
| `/model [nama-model]` | Melihat atau mengganti model |
| `/project [jalur]` | Melihat atau mengganti folder proyek |
| `/memory` | Menampilkan informasi file `CLAUDE.md` di folder proyek aktif |

Perintah tersedia melalui antarmuka chat; tidak semua perintah menerima argumen kosong untuk mengubah pengaturan.

## Teknologi

| Bagian | Pilihan |
| --- | --- |
| Bahasa | TypeScript / JavaScript (Node.js) |
| Backend | Node.js, Express, ws (WebSocket) |
| Mesin agen | `@anthropic-ai/claude-agent-sdk` |
| Tampilan | React, Vite, Tailwind CSS, react-markdown |
| Sumber model | 9Router |

## Prasyarat

- [Node.js](https://nodejs.org/) (proyek ini diuji dengan Node.js v24)
- [9Router](https://github.com/nightwalker89/9router) terpasang dan sudah dikonfigurasi dengan minimal satu provider
- Variabel lingkungan untuk menyambungkan SDK ke 9Router (lihat bagian di bawah)

## Instalasi

```bash
git clone <url-repositori-ini>
cd vibe-app

# paket backend
npm install

# paket tampilan
cd client
npm install
cd ..
```

## Konfigurasi

Atur dua variabel lingkungan agar Agent SDK terhubung ke 9Router. Isi alamat dan key sesuai menu **Endpoint & Key** di dashboard 9Router (`http://localhost:20128`).

PowerShell:

```powershell
$env:ANTHROPIC_BASE_URL="http://localhost:20128"
$env:ANTHROPIC_AUTH_TOKEN="isi_key_dari_dashboard_9router"
```

Command Prompt (cmd):

```
set ANTHROPIC_BASE_URL=http://localhost:20128
set ANTHROPIC_AUTH_TOKEN=isi_key_dari_dashboard_9router
```

Pengaturan di atas hanya berlaku untuk jendela terminal yang sama. **Jangan menulis key asli ke dalam kode atau mengunggahnya ke GitHub.**

Nama model diatur di `server.mjs` pada opsi `model` (saat ini memakai combo 9Router bernama `Vibe_Code`). Ganti sesuai nama combo atau model milik Anda.

## Menjalankan

Skrip utama menjalankan backend dan frontend pengembangan, memeriksa 9Router, lalu membuka aplikasi di Microsoft Edge:

```bash
npm start
```

Secara default frontend berjalan di `http://localhost:5173` dan backend di `http://localhost:3000`. Pastikan dependensi root dan frontend sudah dipasang, serta konfigurasi 9Router dan token sudah tersedia.

Untuk menjalankan komponennya secara terpisah:

```bash
# Terminal 1 - folder utama proyek
node server.mjs

# Terminal 2 - folder client
cd client
npm run dev
```

Untuk membuat build frontend produksi:

```bash
cd client
npm run build
```

Backend menyajikan file dari `client/dist` jika build tersebut tersedia. Saat mengakses lewat frontend Vite, konfigurasi Vite meneruskan koneksi WebSocket `/ws` ke backend di `localhost:3000`.

## Struktur proyek

```
vibe-app/
├── start.mjs            # menjalankan router, backend, dan frontend pengembangan
├── server.mjs           # Express, WebSocket, Agent SDK, sesi, dan lampiran
├── jadwal-store.mjs     # penyimpanan jadwal per proyek, kunci, klaim global, registry, migrasi
├── scheduler.mjs        # tampilan/edit jadwal satu proyek untuk antarmuka
├── latar.mjs            # penjaga jadwal Windows
├── test.mjs             # skrip uji koneksi Agent SDK ke 9Router
├── public/              # aset/halaman statis tambahan
├── client/              # antarmuka React + Vite + Tailwind CSS
│   ├── src/
│   │   ├── App.tsx       # chat, perintah, sesi, lampiran, dan persetujuan alat
│   │   ├── index.css     # gaya global dan scrollbar
│   │   └── App.css       # gaya tambahan
│   └── vite.config.ts    # plugin React/Tailwind dan proxy WebSocket
├── .vibe/               # data sesi dan lampiran lokal (dibuat saat digunakan)
└── package.json         # skrip dan dependensi backend
```

Data di `.vibe/` bersifat lokal untuk folder proyek aktif. Pastikan folder tersebut dan file rahasia tidak ikut dikomit.

## Catatan penting

- **Risiko akun provider.** Sebagian provider di 9Router bekerja dengan menggunakan sesi login (OAuth) dari layanan lain. 9Router sendiri menampilkan peringatan bahwa akun dapat dibatasi atau diblokir karena penggunaan lewat proxy tidak dijamin diizinkan. Gunakan dengan risiko sendiri, dan sebaiknya jangan memakai akun utama.
- **Privasi kode.** Isi proyek dan prompt dikirim ke provider yang dipilih di 9Router, bukan langsung ke Anthropic. Jangan mengirim kode yang berisi data rahasia.
- **Kuota terbatas.** Provider gratis memiliki batas pemakaian yang dapat berubah sewaktu-waktu.
- **Izin tindakan.** Asisten dapat mengubah file dan menjalankan perintah di folder kerja. Gunakan pada folder yang aman, dan periksa isi permintaan sebelum menekan **Izinkan**.
- Proyek ini tidak berafiliasi dengan Anthropic, AWS, maupun pembuat 9Router.

## Lisensi

Belum ditentukan. Tambahkan file `LICENSE` sesuai kebutuhan sebelum membagikan proyek ini secara luas.
