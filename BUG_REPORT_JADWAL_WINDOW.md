# Bug report: pekerjaan jadwal berjalan tanpa jendela Vibe-App yang terlihat

## Ringkasan

Di Windows, pekerjaan terjadwal dapat mulai dan menyelesaikan tugasnya di proses latar belakang tanpa jendela Vibe-App yang terlihat/aktif untuk menunjukkan progres. Pengguna mengharapkan jendela Vibe-App muncul ketika pekerjaan dimulai, terutama setelah semua jendela aplikasi ditutup.

## Perilaku yang diharapkan

- Penjaga jadwal tetap dapat menyalakan server saat waktu pekerjaan tiba.
- Server membuka jendela Edge/Vibe-App khusus untuk jadwal bila belum ada.
- Pekerjaan hanya dikirim ke koneksi jendela jadwal khusus, bukan ke koneksi Vibe-App lain yang mungkin tersembunyi, tersambung ulang, atau tidak sedang digunakan.
- Jendela khusus ditampilkan ke depan agar pengguna dapat melihat pekerjaan berjalan.
- Jendela Vibe-App lain yang sedang digunakan tidak mengambil alih pekerjaan jadwal.

## Konteks dan dugaan penyebab

Server mengirim pesan `jadwal_mulai` ke koneksi WebSocket pertama yang tersedia dan tidak sibuk. Koneksi itu tidak dijamin milik jendela jadwal otomatis. Akibatnya pekerjaan bisa berjalan pada jendela/proses yang tidak terlihat oleh pengguna. Status pekerjaan tetap berubah dan tugas dapat selesai, sehingga gejalanya tampak seperti pekerjaan hanya berjalan di latar belakang.

## Perubahan penanganan

- `server.mjs` menandai koneksi WebSocket dengan parameter `?jadwal=1` sebagai klien jendela jadwal otomatis.
- Koordinator antrean hanya mengirim pekerjaan ke klien khusus tersebut. Jika klien khusus belum tersambung, server meminta jendela jadwal dibuka dan menunggu koneksinya sebelum menawarkan pekerjaan.
- Jendela khusus dinaikkan ke depan saat pekerjaan dimulai.
- `client/src/App.tsx` mempertahankan penanda `jadwal=1` pada URL dan URL WebSocket, termasuk setelah parameter proyek dibaca dan saat WebSocket tersambung ulang.
- Tes jadwal-store dimasukkan ke perintah `npm test`.

## Verifikasi yang sudah dilakukan

- `npm test`: 21 tes lulus.
- `npm --prefix client run build`: berhasil.
- `npm --prefix client run lint`: selesai; menghasilkan peringatan lint yang sudah ada pada bagian lain proyek.
- Uji jadwal manual dijadwalkan untuk 12 Desember 2026 pukul 12:51 waktu lokal. Setelah waktu tersebut, `test/jadwal-uji-otomatis.txt` muncul dengan isi `Jadwal otomatis berhasil dijalankan.` Ini membuktikan tugas uji dijalankan, tetapi **tidak membuktikan jendela terlihat atau berhasil dibawa ke depan**.

## Catatan untuk investigasi lanjutan

Pada saat uji manual dibuat, pemeriksaan menunjukkan server dan penjaga sudah aktif. Proses server yang sudah berjalan tidak memuat ulang `server.mjs` secara otomatis setelah file kode diubah. Karena itu, hasil uji manual hanya bukti bahwa penjadwalan bekerja; jangan menganggapnya sebagai verifikasi langsung terhadap perubahan server di commit ini. Untuk menguji perubahan jendela, mulai ulang server agar memakai kode terbaru, jadwalkan tugas ringan sekitar dua menit ke depan, tutup semua jendela Vibe-App/Edge, lalu periksa:

1. Apakah jendela Vibe-App khusus muncul saat jadwal mulai?
2. Apakah jendela terlihat di depan (bukan hanya ikon berkedip di taskbar)?
3. Apakah progres pekerjaan terlihat dan pekerjaan selesai?
4. Apakah pekerjaan tetap berjalan tanpa mencuri sesi dari jendela Vibe-App biasa jika jendela biasa dibiarkan terbuka?
5. Jika jendela tidak muncul, catat status pekerjaan di `.vibe/jadwal.json`, `~/.vibe-app/latar.log`, dan output server.

Uji manual hanya membuat `test/jadwal-uji-otomatis.txt`; file itu adalah artefak uji lokal, bukan bagian dari perubahan kode.
