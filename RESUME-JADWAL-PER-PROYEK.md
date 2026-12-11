## Pembaruan (2026-12-11, setelah perbaikan)

Arsitektur diganti sesuai rekomendasi di bawah. Dokumen asli dipertahankan sebagai riwayat; bagian "Bug dan risiko" menggambarkan keadaan SEBELUM perbaikan ini.

Yang berubah:
- `jadwal-store.mjs` (baru): semua operasi menerima `projectDir` eksplisit; kunci lintas proses; tulis atomik dengan pengulangan EPERM/EBUSY; klaim global satu pekerjaan; registry atomik; migrasi idempoten dengan cadangan; satu kontrak status/kedaluwarsa.
- `scheduler.mjs`: hanya tampilan jadwal satu proyek; `gantiFile()` mutable dan antrean tulis yang bisa "keracunan" dihapus.
- `server.mjs`: `PROJECT_DIR` tidak lagi diubah oleh pekerjaan terjadwal (konteks proyek per permintaan lewat `AsyncLocalStorage`); status sibuk per koneksi menggantikan flag global; hasil dicatat di proyek pemilik; galat asli tidak diratakan; `periksaIdle()` dan penutupan jendela memperhitungkan semua proyek.
- `latar.mjs`: memakai penyimpanan yang sama; loop pemeriksaan tidak lagi bisa mati karena satu galat.
- Klien: `jadwal_jalan` ikut mengirim `projectDir`.

Penyebab dua bug yang dilaporkan (yang bisa dipastikan dari kode): pindah proyek lewat `gantiFile()` bisa gagal karena antrean tulis yang pernah gagal, atau `rename` yang ditolak Windows saat berkas dipakai server/penjaga, lalu galat apa pun ditelan menjadi "Folder proyek tidak ditemukan"; dan proyek kedua tidak pernah bisa diambil selama jendela terbuka (`wss.clients.size` selalu > 0 sehingga pekerjaan proyek lain menunggu selamanya). Penyebab persis di mesin Windows Anda belum bisa direproduksi dari sini.

Verifikasi: `npm test` (16 tes: isolasi A/B, dua jadwal bersamaan, A lalu B, klaim paralel, banyak proses menulis bersamaan, klaim mati, registry berisi folder hilang, berkas rusak, migrasi idempoten); uji end-to-end server sungguhan dengan dua proyek; uji asap penjaga; `node --check`; analisis `no-undef`; build frontend. BELUM diuji di Windows: jendela Edge layar penuh, `taskkill`, 9Router, laptop tidur/bangun, dan eksekusi model sungguhan lewat 9Router.

---

# Resume: Jadwal pekerjaan terpisah per proyek

Tanggal catatan: 2026-12-11
Status: implementasi parsial, belum layak dianggap selesai. Jangan commit perubahan sebelum bug di bawah ditinjau dan pengujian end-to-end lulus.

## Tujuan pengguna

Pengguna ingin pekerjaan terjadwal terpisah mengikuti pola percakapan proyek: ketika membuka proyek A, UI hanya menampilkan jadwal proyek A; proyek B memiliki daftar dan riwayatnya sendiri. Sebelumnya daftar/status disimpan global sehingga jadwal proyek berbeda tercampur.

Pengguna juga mengusulkan koordinasi global: walaupun daftar per proyek terpisah, penjaga dapat menemukan pekerjaan dari semua proyek, mendeteksi waktu bersamaan/berdekatan, lalu mengantrekan dan menjalankannya bergiliran. Dua pekerjaan jatuh tempo di waktu sama tidak seharusnya otomatis membuat salah satunya gagal. Tidak boleh mengganti konteks proyek server ketika pengguna sedang memakai sesi biasa.

## Cara kerja lama yang diketahui

- `scheduler.mjs` `Penjadwal` mengelola satu file, menerima `file` di constructor.
- Server sebelumnya menyimpan jadwal global di `~/.vibe-app/jadwal.json`.
- Riwayat pekerjaan sudah terpisah di `.vibe/jadwal-sesi/<sessionId>.json` pada proyek pemilik pekerjaan.
- Guardian Windows `latar.mjs` sebelumnya membaca file jadwal global, lalu menjalankan server menjelang waktu jadwal.
- `server.mjs` memiliki satu variabel `PROJECT_DIR` mutable dan satu scheduler aktif. Alur `project_change` dan jadwal memakai `gantiProject()`.
- Status jadwal antara lain `menunggu`, `antre`, `berjalan`, `selesai`, `gagal`, `terlewat`.

## Perubahan parsial yang saat ini ada

Perubahan belum commit; branch yang terakhir diketahui `main`. Jangan masukkan folder `test/` yang untracked. Ada test baru `scheduler.test.mjs` yang dibuat untuk memvalidasi pemisahan file scheduler.

File yang berubah:
- `server.mjs`
- `scheduler.mjs`
- `latar.mjs`
- `README.md`
- `scheduler.test.mjs` (baru)

Perubahan yang dicoba:
1. Path daftar per proyek diarahkan ke `<projectDir>/.vibe/jadwal.json`.
2. Registry pengguna `~/.vibe-app/proyek-jadwal.json` mencatat path proyek untuk dibaca guardian.
3. Migrasi dari `~/.vibe-app/jadwal.json` mencoba menyalin job lama berdasarkan `projectDir`, deduplikasi ID, dan tidak menghapus file sumber lama.
4. Guardian membaca file proyek terdaftar serta file jadwal global lama, menandai jadwal jatuh tempo sebagai antre/terlewat, lalu memilih proyek due.
5. Ada usaha sinkronisasi/antrean global di server untuk memilih pekerjaan antre dari proyek, memindahkan project context, dan menghindari menjalankan dua pekerjaan bersamaan.
6. Panjang masa antrean sempat diubah menjadi 24 jam agar pekerjaan kedua tidak langsung gagal karena pekerjaan pertama sedang berjalan.
7. Tes `scheduler.test.mjs` untuk penyimpanan dan tampilan data scheduler A/B terpisah pernah lolos.
8. Pemeriksaan sintaks `node --check` dan build `npm run build --prefix client` pernah lolos.

Semua ini hanya membuktikan subset kecil. Tes scheduler unit tidak membuktikan guardian/server/socket/background berfungsi end-to-end.

## Bug dan risiko yang ditemukan

### Teramati oleh pengguna

1. Pengguna menguji dua pekerjaan pada dua proyek berbeda dan keduanya tidak berjalan dengan benar:
   - Proyek A berstatus **Gagal**, catatan: `Folder proyek tidak ditemukan: D:\Project Visual Studio Code\vibe-app`.
   - Folder tersebut diperiksa dari sesi pengembangan dan memang ada (`Test-Path` mengembalikan True). Jadi pesan kegagalan kemungkinan menutupi masalah lain pada alur pemindahan/muat project atau scheduler, bukan folder benar-benar hilang.
   - Proyek B berstatus **Terlewat**, catatan UI: `Dilewati karena Vibe-App tidak aktif`.
2. Pengguna mengonfirmasi daftar jadwal per proyek sudah terpisah dan hanya terlihat di proyek tempat pekerjaan dibuat. Ini konfirmasi UI manual untuk pemisahan daftar, bukan konfirmasi eksekusi background.
3. Pengguna sebelumnya melihat berulang di terminal `Sinkron jadwal: sedangJalan is not defined`. Penyebab: fungsi global merujuk variabel `sedangJalan` yang hanya dideklarasikan dalam scope handler koneksi. Perubahan parsial mengganti ini dengan boolean global `adaPermintaanAsistenBerjalan`; perlu audit race dan reset flag pada seluruh exit path.

### Masalah desain/implementasi yang belum terpecahkan

1. **Satu scheduler mutable untuk banyak proyek.** `penjadwal.gantiFile()` mengganti proyek/file scheduler yang dipakai server. Pergantian selama request WebSocket, scheduler tick, atau write dapat menyebabkan UI/session/data salah proyek. Snapshot file membantu mencegah write ke path yang salah, tetapi belum cukup untuk operasi bersamaan/atomic.
2. **Konteks proyek berubah global.** Fungsi agent memakai `PROJECT_DIR` sebagai cwd, dan helper sesi/riwayat juga membaca `PROJECT_DIR`. Pekerjaan latar proyek lain tidak boleh mengganti konteks sesi pengguna yang aktif. Boolean `MODE_JADWAL_LATAR` baru dicoba untuk membatasi sebagian alur, belum membentuk arsitektur terisolasi yang meyakinkan.
3. **Alur global antrean belum dibuktikan.** `sinkronJadwalGlobal()` saat ini mencoba membaca seluruh file lalu mengubah project context dan mengirim `jadwal_mulai` ke socket. Periksa apakah listener UI bisa menerima `jadwal_mulai` yang dikirim melalui `siarkan`/WebSocket, apakah hanya job proyek aktif yang bisa diklaim, apakah server background tanpa browser membuka jendela dan kemudian menerima event, serta apakah klaim disimpan ke file pemilik yang benar.
4. **Duplikasi/lomba pemrosesan (race).** `sinkronJadwalGlobal()` dapat berjalan dari interval; guardian juga membaca/menulis antre status. Belum ada lock lintas proses yang mencegah dua instance/server/guardian mengklaim job yang sama. File `.tmp` harus aman untuk write bersamaan; global scheduler flag hanya melindungi satu instance proses.
5. **Antrean jobs beda proyek.** Setelah satu job berjalan di proyek A, job B harus tetap `antre` dan diproses otomatis setelah A selesai. Saat ini, periksa alur selesai: UI server mungkin tidak memanggil kembali sinkronisasi global setelah complete; polling interval server yang diubah hanya aktif pada mode latar. Server UI aktif juga tidak boleh berpindah proyek otomatis saat socket pengguna terbuka.
6. **Status `berjalan` restart.** `Penjadwal.muat()` mengubah job `berjalan` menjadi gagal pada startup, tapi guardian/server bisa memuat file per proyek dan prosesnya mungkin hidup kembali; pastikan status tidak salah diubah oleh server yang sekadar membuka proyek.
7. **Masa antre 24 jam dan aturan terlewat.** Penjadwal lokal tidak lagi mengakhiri job antre lewat `BATAS_ANTRE_MS` setelah perubahan terakhir, sementara server sinkron dan guardian punya logika masing-masing. Kontrak status/expiry harus tunggal dan teruji. Apakah job satu jam lewat masih boleh dijalankan atau harus terlewat? Kebijakan pengguna awal menyebut jadwal yang lewat lebih dari dua menit ditandai terlewat; bedakan keterlambatan karena antrean dengan komputer mati.
8. **Registry dan migrasi.** Registry dapat berisi path yang dipindah/dihapus; guardian harus melanjutkan proyek lain. Perlu validasi format job, projectDir harus konsisten dengan folder berkas, ID dedup yang scoped ke project. Migrasi harus punya backup dan test; file lama tetap tidak dihapus. Catat path registry secara atomic; implementasi sekarang menulis langsung.
9. **Server idle/guardian.** Fungsi idle server hanya melihat scheduler proyek aktif, bukan semua proyek. Bisa mematikan guardian saat ada jadwal di proyek lain atau mempertahankan server/router tidak sesuai. Audit `periksaIdle()`, `adaPekerjaanMenunggu()`, `adaPekerjaanDekat()`, guardian status/auto stop.
10. **Klaim/import bermasalah.** Tinjau import `BATAS_ANTRE_MS` jika tidak dipakai, dan semua variabel status global. Pastikan error message asli tidak diratakan menjadi “Folder proyek tidak ditemukan”.
11. **File README.** Sebagian uraian background menyebut model baru tapi belum sepenuhnya akurat; pastikan dokumentasi menjelaskan data per project, registry global, antrean, batas offline/terlewat, dan perilaku saat server biasa terbuka.
12. **Tes.** `npm test --if-present` gagal karena package.json memang punya placeholder `Error: no test specified`; `node --test` mencoba menjalankan folder `test/` untracked yang berisi script browser (`document` undefined), jadi itu bukan test suite proyek dan jangan masukkan/ubah/commit folder `test/` tanpa izin.

## Rekomendasi implementasi berikutnya

Jangan terus menambal satu scheduler mutable sebelum memutuskan arsitektur. Pilihan lebih aman:

- Pisahkan fungsi storage/job repository per proyek: operasi baca/tulis/claim/update selalu menerima `projectDir` eksplisit, tidak bergantung pada `PROJECT_DIR` mutable.
- UI/server biasa hanya memuat repository proyek aktif dan menampilkan jadwal lokal. Project switch mengganti tampilan/repository hanya untuk UI.
- Guardian membaca registry seluruh proyek dan bertindak sebagai koordinator. Ia boleh menentukan due jobs, tetapi jangan mengubah konteks server sesi interaktif yang sedang digunakan.
- Eksekusi background memakai server/worker terpisah dengan `VIBE_PROJECT_DIR` eksplisit, atau mekanisme worker tunggal yang mengambil job berdasarkan (projectDir,id). Worker menulis status ke file proyek pemilik tanpa membuat daftar proyek lain tampil di UI.
- Terapkan lock global (file lock/port/atomic claim) untuk menjamin hanya satu background job berjalan secara global. Klaim harus atomic dan idempotent; jobs lain tetap antre.
- Setelah selesai, worker memilih antrean berikutnya, termasuk lintas proyek, dan hanya tidur setelah semua job selesai/menunggu jauh.
- Migrasi lama dibuat idempotent dan atomik, dedup berdasarkan project+ID, backup sumber global, tidak hapus file sumber.
- Tes otomatis dengan dua/tiga temp project: daftar A/B terisolasi; dua due bersamaan; A berjalan lalu B menyusul; status dan session history tersimpan di pemiliknya; folder registry mati tidak menghalangi proyek valid; server interaktif tidak berpindah proyek; worker restart/claim tidak menggandakan pekerjaan; legacy migration idempotent.
- Tambah skrip npm test yang secara eksplisit hanya menjalankan file test yang disetujui (mis. `node --test scheduler.test.mjs`), tanpa memasukkan folder `test/` untracked.

## Verifikasi terakhir yang diketahui

- `node --check server.mjs`, `node --check scheduler.mjs`, `node --check latar.mjs`: pernah lolos setelah sebagian edit, tetapi harus jalankan ulang setelah perubahan terakhir.
- `node --test scheduler.test.mjs`: satu tes penyimpanan terpisah lulus.
- `npm run build --prefix client`: berhasil.
- `git diff --check`: pernah lolos selain peringatan normal LF/CRLF.
- Tidak ada tes end-to-end background yang lulus.
- Belum ada commit/push.
- `test/` untracked dan harus tetap dikecualikan.
- Baseline rollback yang disebut pengguna: commit `b40889a` (judul: `Persist assistant response duration in history`). Branch aktif terakhir `main`.

## Instruksi untuk AI berikutnya

1. Baca file ini dan `git diff` terlebih dahulu; jangan percaya bahwa perubahan parsial aman hanya karena build/syntax berhasil.
2. Jangan menghapus atau menyertakan `test/` untracked.
3. Pertahankan data user dan legacy file; gunakan temp fixtures.
4. Reproduksi dahulu error `sedangJalan is not defined` (sudah diedit, pastikan benar-benar tidak ada lagi).
5. Perbaiki desain worker/queue lintas proyek, jangan hanya menekan error folder tidak ditemukan.
6. Jalankan tes unit, tes integrasi worker/guardian dengan temp projects, `node --check`, build frontend, dan `git diff --check`.
7. Commit/push hanya jika diminta/diizinkan pengguna dan tes background lintas proyek lulus. Jika tidak, laporkan daftar bug dan perubahan yang masih lokal.
