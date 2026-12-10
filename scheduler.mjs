// Penjadwal pekerjaan Vibe-App: menyimpan jadwal di satu file milik pengguna dan
// menentukan kapan sebuah pekerjaan jatuh tempo. Tidak tahu apa pun soal WebSocket
// atau Agent SDK; server.mjs yang menjalankan pekerjaannya lewat jendela Vibe-App.
//
// Status pekerjaan:
//   menunggu  -> belum waktunya
//   antre     -> sudah waktunya, menunggu jendela Vibe-App mengambilnya
//   berjalan  -> sedang dikerjakan asisten
//   selesai | gagal | terlewat (dilewati karena komputer tidak aktif pada waktunya)
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const TOLERANSI_MS = 2 * 60 * 1000; // lewat dari ini = dilewati
export const BATAS_ANTRE_MS = 3 * 60 * 1000; // tidak ada jendela yang mengambil = gagal
export const MAKS_JADWAL = 100;
const MAKS_JUDUL = 120;
const MAKS_DESKRIPSI = 8000;
const STATUS = [
  "menunggu",
  "antre",
  "berjalan",
  "selesai",
  "gagal",
  "terlewat",
];

const POLA_TANGGAL = /^(\d{4})-(\d{2})-(\d{2})$/;
const POLA_WAKTU = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const waktuJalan = (j) =>
  new Date(`${j.tanggal}T${j.waktu}:00`).getTime();

// Tanggal seperti 2026-02-30 diterima Date (digulung ke Maret), jadi dicek ulang.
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
  return { id, judul, deskripsi, tanggal, waktu };
}

const layak = (j) =>
  j &&
  typeof j.id === "string" &&
  typeof j.judul === "string" &&
  typeof j.deskripsi === "string" &&
  typeof j.tanggal === "string" &&
  typeof j.waktu === "string" &&
  typeof j.projectDir === "string" &&
  STATUS.includes(j.status);

export class Penjadwal {
  #file;
  #jam;
  #jobs = [];
  #antrianTulis = Promise.resolve();
  #onAntre;
  #onBerubah;
  #timer = null;

  constructor({
    file,
    jam = Date.now,
    onAntre = () => {},
    onBerubah = () => {},
  }) {
    this.#file = file;
    this.#jam = jam;
    this.#onAntre = onAntre;
    this.#onBerubah = onBerubah;
  }

  async muat() {
    try {
      const d = JSON.parse(await fs.readFile(this.#file, "utf-8"));
      this.#jobs = Array.isArray(d.jobs) ? d.jobs.filter(layak) : [];
    } catch {
      this.#jobs = [];
    }
    // Pekerjaan yang sedang berjalan ketika server berhenti tidak bisa dilanjutkan.
    let ubah = false;
    for (const j of this.#jobs) {
      if (j.status === "berjalan") {
        j.status = "gagal";
        j.catatan = "Terputus: Vibe-App berhenti saat pekerjaan berjalan.";
        j.selesai = this.#jam();
        ubah = true;
      }
    }
    if (ubah) await this.#simpan();
  }

  #simpan() {
    const tulis = async () => {
      await fs.mkdir(path.dirname(this.#file), { recursive: true });
      const tmp = this.#file + ".tmp";
      await fs.writeFile(
        tmp,
        JSON.stringify({ versi: 1, jobs: this.#jobs }, null, 2),
        "utf-8",
      );
      await fs.rename(tmp, this.#file);
    };
    this.#antrianTulis = this.#antrianTulis.then(tulis, tulis);
    return this.#antrianTulis;
  }

  async #catat() {
    try {
      await this.#simpan();
    } finally {
      this.#onBerubah();
    }
  }

  daftar() {
    return this.#jobs.map((j) => ({ ...j }));
  }
  ambil(id) {
    const j = this.#jobs.find((x) => x.id === id);
    return j ? { ...j } : null;
  }
  antre() {
    return this.#jobs
      .filter((j) => j.status === "antre")
      .map((j) => ({ ...j }));
  }

  async simpan(arg, projectDir) {
    const p = periksaMasukan(arg, this.#jam());
    if (p.galat) return { ok: false, galat: p.galat };
    const ada = this.#jobs.find((j) => j.id === p.id);
    if (ada) {
      if (ada.status !== "menunggu")
        return {
          ok: false,
          galat: "Hanya pekerjaan berstatus menunggu yang bisa diubah.",
        };
      Object.assign(ada, {
        judul: p.judul,
        deskripsi: p.deskripsi,
        tanggal: p.tanggal,
        waktu: p.waktu,
      });
    } else {
      if (this.#jobs.length >= MAKS_JADWAL)
        return {
          ok: false,
          galat: `Daftar penuh (${MAKS_JADWAL}). Hapus pekerjaan lama dulu.`,
        };
      this.#jobs.push({
        id: p.id,
        judul: p.judul,
        deskripsi: p.deskripsi,
        tanggal: p.tanggal,
        waktu: p.waktu,
        projectDir,
        status: "menunggu",
        dibuat: this.#jam(),
      });
    }
    await this.#catat();
    return { ok: true, id: p.id };
  }

  async hapus(id) {
    const i = this.#jobs.findIndex((j) => j.id === id);
    if (i < 0) return { ok: false, galat: "Pekerjaan tidak ditemukan." };
    if (this.#jobs[i].status === "berjalan")
      return {
        ok: false,
        galat:
          "Pekerjaan sedang berjalan. Hentikan dulu dengan tombol berhenti.",
      };
    this.#jobs.splice(i, 1);
    await this.#catat();
    return { ok: true };
  }

  // Sinkron: hanya satu jendela yang boleh mengambil sebuah pekerjaan.
  klaim(id) {
    const j = this.#jobs.find((x) => x.id === id);
    if (!j || j.status !== "antre") return false;
    j.status = "berjalan";
    j.mulai = this.#jam();
    this.#catat().catch(() => {});
    return true;
  }

  async selesai(id, status, catatan = "", sessionId = null) {
    const j = this.#jobs.find((x) => x.id === id);
    if (!j) return;
    j.status = status === "selesai" ? "selesai" : "gagal";
    j.selesai = this.#jam();
    j.catatan = catatan;
    if (sessionId) j.sessionId = sessionId;
    await this.#catat();
  }

  async tik() {
    const sekarang = this.#jam();
    let ubah = false;
    for (const j of this.#jobs) {
      if (j.status === "menunggu") {
        const jatuhTempo = waktuJalan(j);
        if (sekarang < jatuhTempo) continue;
        ubah = true;
        if (sekarang - jatuhTempo > TOLERANSI_MS) {
          j.status = "terlewat";
          j.catatan =
            "Dilewati: Vibe-App tidak aktif pada waktu yang dijadwalkan.";
          j.selesai = sekarang;
        } else {
          j.status = "antre";
          j.antreSejak = sekarang;
        }
      } else if (
        j.status === "antre" &&
        sekarang - (j.antreSejak ?? 0) > BATAS_ANTRE_MS
      ) {
        j.status = "gagal";
        j.catatan =
          "Tidak ada jendela Vibe-App yang menjalankan pekerjaan ini.";
        j.selesai = sekarang;
        ubah = true;
      }
    }
    if (ubah) await this.#catat();
    for (const j of this.#jobs)
      if (j.status === "antre") this.#onAntre({ ...j });
  }

  mulai(intervalMs = 15000) {
    this.berhenti();
    const jalan = () =>
      this.tik().catch((e) => console.error("Penjadwal:", e.message));
    this.#timer = setInterval(jalan, intervalMs);
    jalan();
  }
  berhenti() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
