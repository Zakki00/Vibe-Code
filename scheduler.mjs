// Penjadwal pekerjaan Vibe-App: tampilan + pengeditan daftar jadwal SATU proyek (dipakai UI).
// Semua penyimpanan, penguncian, klaim, dan aturan waktu ada di jadwal-store.mjs.
import { randomUUID } from "node:crypto";
import {
  waktuJalan,
  antrekanJatuhTempo,
  bacaProyek,
  ubahProyek,
} from "./jadwal-store.mjs";

export { TOLERANSI_MS, BATAS_ANTRE_MS, waktuJalan } from "./jadwal-store.mjs";
export const MAKS_JADWAL = 100;
const MAKS_JUDUL = 120;
const MAKS_DESKRIPSI = 8000;
const POLA_TANGGAL = /^(\d{4})-(\d{2})-(\d{2})$/;
const POLA_WAKTU = /^([01]\d|2[0-3]):([0-5]\d)$/;

function tanggalNyata(tanggal) {
  const m = POLA_TANGGAL.exec(tanggal);
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return (
    d.getFullYear() === Number(m[1]) &&
    d.getMonth() === Number(m[2]) - 1 &&
    d.getDate() === Number(m[3])
  );
}

export const EFFORT_VALID = ["low", "medium", "high", "xhigh"];
const MAKS_MODEL = 120;

export function periksaMasukan(arg, sekarang) {
  if (!arg || typeof arg !== "object")
    return { galat: "Data pekerjaan tidak valid." };
  const judul = typeof arg.judul === "string" ? arg.judul.trim() : "";
  const deskripsi =
    typeof arg.deskripsi === "string" ? arg.deskripsi.trim() : "";
  const tanggal = typeof arg.tanggal === "string" ? arg.tanggal : "";
  const waktu = typeof arg.waktu === "string" ? arg.waktu : "";
  if (!judul) return { galat: "Judul pekerjaan wajib diisi." };
  if (judul.length > MAKS_JUDUL)
    return { galat: `Judul maksimal ${MAKS_JUDUL} karakter.` };
  if (!deskripsi) return { galat: "Deskripsi pekerjaan wajib diisi." };
  if (deskripsi.length > MAKS_DESKRIPSI)
    return { galat: `Deskripsi maksimal ${MAKS_DESKRIPSI} karakter.` };
  if (!tanggalNyata(tanggal) || !POLA_WAKTU.test(waktu))
    return { galat: "Tanggal atau waktu tidak valid." };
  if (waktuJalan({ tanggal, waktu }) <= sekarang)
    return {
      galat:
        "Waktu tersebut sudah lewat. Pilih tanggal dan jam setelah sekarang.",
    };
  const id =
    typeof arg.id === "string" && /^[\w-]{1,64}$/.test(arg.id)
      ? arg.id
      : randomUUID();
  // Model dan effort milik pekerjaan ini saja. Kosong = ikuti pengaturan Vibe-App saat pekerjaan berjalan.
  const model = typeof arg.model === "string" ? arg.model.trim() : "";
  if (model.length > MAKS_MODEL)
    return { galat: "Nama model terlalu panjang." };
  const effort = typeof arg.effort === "string" ? arg.effort.trim() : "";
  if (effort && !EFFORT_VALID.includes(effort))
    return { galat: "Effort tidak valid." };
  return { id, judul, deskripsi, tanggal, waktu, model, effort };
}

export class Penjadwal {
  #dir;
  #jam;
  #jobs = [];
  #onBerubah;
  #timer = null;

  constructor({ dir, jam = Date.now, onBerubah = () => {} }) {
    this.#dir = dir;
    this.#jam = jam;
    this.#onBerubah = onBerubah;
  }

  get dir() {
    return this.#dir;
  }

  // Hanya mengganti proyek yang DITAMPILKAN UI. Tidak menyentuh pekerjaan yang sedang berjalan
  // di proyek lain: setiap operasi membawa dir miliknya sendiri.
  async gantiProyek(dir) {
    this.#dir = dir;
    await this.segarkan(false);
    this.#onBerubah();
  }

  // Membaca ulang dari berkas (perubahan oleh penjaga/proses lain). Mengembalikan true bila berubah.
  async segarkan(beritahu = true) {
    const dir = this.#dir;
    const jobs = await bacaProyek(dir);
    if (dir !== this.#dir) return false;
    const berubah = JSON.stringify(jobs) !== JSON.stringify(this.#jobs);
    this.#jobs = jobs;
    if (berubah && beritahu) this.#onBerubah();
    return berubah;
  }

  #terapkan(dir, jobs) {
    if (dir !== this.#dir) return; // proyek tampilan sudah berganti selama operasi berlangsung
    this.#jobs = jobs;
    this.#onBerubah();
  }

  daftar() {
    return this.#jobs.map((job) => ({ ...job }));
  }
  ambil(id) {
    const job = this.#jobs.find((item) => item.id === id);
    return job ? { ...job } : null;
  }
  antre() {
    return this.#jobs
      .filter((job) => job.status === "antre")
      .map((job) => ({ ...job }));
  }

  async simpan(arg) {
    const dir = this.#dir;
    const p = periksaMasukan(arg, this.#jam());
    if (p.galat) return { ok: false, galat: p.galat };
    const r = await ubahProyek(dir, (jobs) => {
      const ada = jobs.find((job) => job.id === p.id);
      if (ada) {
        if (ada.status !== "menunggu")
          return {
            simpan: false,
            nilai: {
              ok: false,
              galat: "Hanya pekerjaan berstatus menunggu yang bisa diubah.",
            },
          };
        Object.assign(ada, {
          judul: p.judul,
          deskripsi: p.deskripsi,
          tanggal: p.tanggal,
          waktu: p.waktu,
          model: p.model,
          effort: p.effort,
        });
      } else {
        if (jobs.length >= MAKS_JADWAL)
          return {
            simpan: false,
            nilai: {
              ok: false,
              galat: `Daftar penuh (${MAKS_JADWAL}). Hapus pekerjaan lama dulu.`,
            },
          };
        jobs.push({
          ...p,
          projectDir: dir,
          status: "menunggu",
          dibuat: this.#jam(),
        });
      }
      return { simpan: true, nilai: { ok: true, id: p.id } };
    });
    if (r.nilai.ok) this.#terapkan(dir, r.jobs);
    return r.nilai;
  }

  async hapus(id) {
    const dir = this.#dir;
    const r = await ubahProyek(dir, (jobs) => {
      const i = jobs.findIndex((job) => job.id === id);
      if (i < 0)
        return {
          simpan: false,
          nilai: { ok: false, galat: "Pekerjaan tidak ditemukan." },
        };
      if (jobs[i].status === "berjalan")
        return {
          simpan: false,
          nilai: {
            ok: false,
            galat:
              "Pekerjaan sedang berjalan. Hentikan dulu dengan tombol berhenti.",
          },
        };
      jobs.splice(i, 1);
      return { simpan: true, nilai: { ok: true } };
    });
    if (r.nilai.ok) this.#terapkan(dir, r.jobs);
    return r.nilai;
  }

  // Menandai jatuh tempo untuk proyek ini lalu membaca ulang. Koordinasi lintas proyek ada di server/penjaga.
  async tik() {
    await antrekanJatuhTempo([this.#dir], this.#jam());
    await this.segarkan();
  }

  mulai(intervalMs = 15000) {
    this.berhenti();
    const tick = () =>
      this.tik().catch((error) => console.error("Penjadwal:", error.message));
    this.#timer = setInterval(tick, intervalMs);
    this.#timer.unref?.();
    tick();
  }
  berhenti() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
