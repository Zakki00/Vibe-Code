// Penjadwal pekerjaan Vibe-App. Pengelolaan satu berkas jadwal; server.mjs menentukan konteks proyek.
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const TOLERANSI_MS = 2 * 60 * 1000;
export const BATAS_ANTRE_MS = 24 * 60 * 60 * 1000;
export const MAKS_JADWAL = 100;
const MAKS_JUDUL = 120;
const MAKS_DESKRIPSI = 8000;
const STATUS = ["menunggu", "antre", "berjalan", "selesai", "gagal", "terlewat"];
const POLA_TANGGAL = /^(\d{4})-(\d{2})-(\d{2})$/;
const POLA_WAKTU = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const waktuJalan = (j) => new Date(`${j.tanggal}T${j.waktu}:00`).getTime();

function tanggalNyata(tanggal) {
  const m = POLA_TANGGAL.exec(tanggal);
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]);
}

export function periksaMasukan(arg, sekarang) {
  if (!arg || typeof arg !== "object") return { galat: "Data pekerjaan tidak valid." };
  const judul = typeof arg.judul === "string" ? arg.judul.trim() : "";
  const deskripsi = typeof arg.deskripsi === "string" ? arg.deskripsi.trim() : "";
  const tanggal = typeof arg.tanggal === "string" ? arg.tanggal : "";
  const waktu = typeof arg.waktu === "string" ? arg.waktu : "";
  if (!judul) return { galat: "Judul pekerjaan wajib diisi." };
  if (judul.length > MAKS_JUDUL) return { galat: `Judul maksimal ${MAKS_JUDUL} karakter.` };
  if (!deskripsi) return { galat: "Deskripsi pekerjaan wajib diisi." };
  if (deskripsi.length > MAKS_DESKRIPSI) return { galat: `Deskripsi maksimal ${MAKS_DESKRIPSI} karakter.` };
  if (!tanggalNyata(tanggal) || !POLA_WAKTU.test(waktu)) return { galat: "Tanggal atau waktu tidak valid." };
  if (waktuJalan({ tanggal, waktu }) <= sekarang) return { galat: "Waktu tersebut sudah lewat. Pilih tanggal dan jam setelah sekarang." };
  const id = typeof arg.id === "string" && /^[\w-]{1,64}$/.test(arg.id) ? arg.id : randomUUID();
  return { id, judul, deskripsi, tanggal, waktu };
}

const layak = (j) => j && typeof j.id === "string" && typeof j.judul === "string" && typeof j.deskripsi === "string" && typeof j.tanggal === "string" && typeof j.waktu === "string" && typeof j.projectDir === "string" && STATUS.includes(j.status);

export class Penjadwal {
  #file;
  #jam;
  #jobs = [];
  #antrianTulis = Promise.resolve();
  #onAntre;
  #onBerubah;
  #timer = null;

  constructor({ file, jam = Date.now, onAntre = () => {}, onBerubah = () => {} }) {
    this.#file = file;
    this.#jam = jam;
    this.#onAntre = onAntre;
    this.#onBerubah = onBerubah;
  }

  async gantiFile(file) {
    await this.#antrianTulis;
    this.#file = file;
    await this.muat();
    this.#onBerubah();
  }

  async muat() {
    const file = this.#file;
    let jobs = [];
    try {
      const data = JSON.parse(await fs.readFile(file, "utf-8"));
      jobs = Array.isArray(data.jobs) ? data.jobs.filter(layak) : [];
    } catch {}
    if (file !== this.#file) return;
    this.#jobs = jobs;
    let changed = false;
    for (const job of this.#jobs) {
      if (job.status === "berjalan") {
        job.status = "gagal";
        job.catatan = "Terputus: Vibe-App berhenti saat pekerjaan berjalan.";
        job.selesai = this.#jam();
        changed = true;
      }
    }
    if (changed) await this.#simpan();
  }

  #simpan() {
    const file = this.#file;
    const jobs = this.#jobs.map((job) => ({ ...job }));
    const write = async () => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ versi: 1, jobs }, null, 2), "utf-8");
      await fs.rename(tmp, file);
    };
    this.#antrianTulis = this.#antrianTulis.then(write, write);
    return this.#antrianTulis;
  }

  async #catat() {
    try { await this.#simpan(); } finally { this.#onBerubah(); }
  }

  daftar() { return this.#jobs.map((job) => ({ ...job })); }
  ambil(id) { const job = this.#jobs.find((item) => item.id === id); return job ? { ...job } : null; }
  antre() { return this.#jobs.filter((job) => job.status === "antre").map((job) => ({ ...job })); }

  async simpan(arg, projectDir) {
    const p = periksaMasukan(arg, this.#jam());
    if (p.galat) return { ok: false, galat: p.galat };
    const ada = this.#jobs.find((job) => job.id === p.id);
    if (ada) {
      if (ada.status !== "menunggu") return { ok: false, galat: "Hanya pekerjaan berstatus menunggu yang bisa diubah." };
      Object.assign(ada, { judul: p.judul, deskripsi: p.deskripsi, tanggal: p.tanggal, waktu: p.waktu });
    } else {
      if (this.#jobs.length >= MAKS_JADWAL) return { ok: false, galat: `Daftar penuh (${MAKS_JADWAL}). Hapus pekerjaan lama dulu.` };
      this.#jobs.push({ ...p, projectDir, status: "menunggu", dibuat: this.#jam() });
    }
    await this.#catat();
    return { ok: true, id: p.id };
  }

  async hapus(id) {
    const i = this.#jobs.findIndex((job) => job.id === id);
    if (i < 0) return { ok: false, galat: "Pekerjaan tidak ditemukan." };
    if (this.#jobs[i].status === "berjalan") return { ok: false, galat: "Pekerjaan sedang berjalan. Hentikan dulu dengan tombol berhenti." };
    this.#jobs.splice(i, 1);
    await this.#catat();
    return { ok: true };
  }

  klaim(id) {
    const job = this.#jobs.find((item) => item.id === id);
    if (!job || job.status !== "antre") return false;
    job.status = "berjalan";
    job.mulai = this.#jam();
    this.#catat().catch(() => {});
    return true;
  }

  async selesai(id, status, catatan = "", sessionId = null) {
    const job = this.#jobs.find((item) => item.id === id);
    if (!job) return;
    job.status = status === "selesai" ? "selesai" : "gagal";
    job.selesai = this.#jam();
    job.catatan = catatan;
    if (sessionId) job.sessionId = sessionId;
    await this.#catat();
  }

  async tik() {
    const now = this.#jam();
    let changed = false;
    for (const job of this.#jobs) {
      if (job.status === "menunggu") {
        const due = waktuJalan(job);
        if (now < due) continue;
        changed = true;
        if (now - due > TOLERANSI_MS) {
          job.status = "terlewat";
          job.catatan = "Dilewati: Vibe-App tidak aktif pada waktu yang dijadwalkan.";
          job.selesai = now;
        } else {
          job.status = "antre";
          job.antreSejak = now;
        }
      }
    }
    if (changed) await this.#catat();
    for (const job of this.#jobs) if (job.status === "antre") this.#onAntre({ ...job });
  }

  mulai(intervalMs = 15000) {
    this.berhenti();
    const tick = () => this.tik().catch((error) => console.error("Penjadwal:", error.message));
    this.#timer = setInterval(tick, intervalMs);
    tick();
  }
  berhenti() { if (this.#timer) clearInterval(this.#timer); this.#timer = null; }
}
