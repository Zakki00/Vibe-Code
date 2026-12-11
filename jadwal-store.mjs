// Penyimpanan jadwal Vibe-App: SEMUA operasi menerima `projectDir` secara eksplisit dan tidak
// bergantung pada variabel proyek "aktif" milik server mana pun. Dipakai bersama oleh server.mjs,
// scheduler.mjs (tampilan satu proyek), dan latar.mjs (penjaga), sehingga ketiganya memakai
// satu kontrak status, satu aturan kedaluwarsa, dan satu mekanisme penguncian.
//
//   <proyek>/.vibe/jadwal.json         daftar pekerjaan milik proyek itu
//   ~/.vibe-app/proyek-jadwal.json     registry proyek (agar penjaga tahu ke mana harus melihat)
//   ~/.vibe-app/jadwal-berjalan.json   klaim global: hanya SATU pekerjaan berjalan di seluruh proyek
//   ~/.vibe-app/jadwal.json            berkas global lama (hanya dibaca untuk migrasi, tidak pernah dihapus)
//
// Status: menunggu -> antre -> berjalan -> selesai | gagal ; menunggu/antre -> terlewat
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";

// ---------- kontrak waktu (satu-satunya tempat aturan ini ditulis) ----------
// Pekerjaan "menunggu" yang baru terdeteksi lebih dari TOLERANSI_MS setelah waktunya dianggap
// terlewat (komputer mati/tidur atau Vibe-App tidak aktif). Pekerjaan yang sudah "antre" TIDAK
// terlewat karena menunggu giliran pekerjaan lain; ia baru kedaluwarsa setelah BATAS_ANTRE_MS.
export const TOLERANSI_MS = 2 * 60 * 1000;
export const BATAS_ANTRE_MS = 24 * 60 * 60 * 1000;
export const KLAIM_BASI_MS = 90 * 1000; // klaim tanpa denyut selama ini dianggap mati
export const STATUS = ["menunggu", "antre", "berjalan", "selesai", "gagal", "terlewat"];
export const AKTIF = ["menunggu", "antre", "berjalan"];
export const CATATAN_TERLEWAT = "Dilewati: Vibe-App tidak aktif pada waktu yang dijadwalkan.";
export const CATATAN_ANTRE_BASI = "Dilewati: terlalu lama menunggu giliran (lebih dari 24 jam).";
export const CATATAN_TERPUTUS = "Terputus: Vibe-App berhenti saat pekerjaan berjalan.";

export const waktuJalan = (j) => new Date(`${j.tanggal}T${j.waktu}:00`).getTime();

export const folderApp = () => process.env.VIBE_APP_HOME || path.join(os.homedir(), ".vibe-app");
const fileRegistry = () => path.join(folderApp(), "proyek-jadwal.json");
const fileLegacy = () => path.join(folderApp(), "jadwal.json");
const fileKlaim = () => path.join(folderApp(), "jadwal-berjalan.json");
export const fileJadwal = (dir) => path.join(dir, ".vibe", "jadwal.json");

const kunciPath = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
export const samaPath = (a, b) => kunciPath(a) === kunciPath(b);

export const layakJob = (j) =>
  !!j &&
  typeof j.id === "string" &&
  typeof j.judul === "string" &&
  typeof j.deskripsi === "string" &&
  typeof j.tanggal === "string" &&
  typeof j.waktu === "string" &&
  STATUS.includes(j.status);

const tidur = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- penguncian lintas proses ----------
// Kunci = direktori `<berkas>.lock` (mkdir bersifat atomik). Kunci yang lebih tua dari `basi` ms
// dianggap sisa proses yang mati dan diambil alih.
export async function denganKunci(target, fn, { tunggu = 10_000, basi = 15_000 } = {}) {
  const kunci = `${target}.lock`;
  const mulai = Date.now();
  await fs.mkdir(path.dirname(kunci), { recursive: true });
  for (;;) {
    try {
      await fs.mkdir(kunci);
      break;
    } catch (e) {
      if (!["EEXIST", "EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
      try {
        const st = await fs.stat(kunci);
        if (Date.now() - st.mtimeMs > basi) {
          await fs.rm(kunci, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue; // kunci baru saja dilepas: coba lagi
      }
      if (Date.now() - mulai > tunggu) throw new Error(`Berkas sedang dipakai proses lain: ${target}`);
      await tidur(10 + Math.random() * 30);
    }
  }
  try {
    return await fn();
  } finally {
    await fs.rm(kunci, { recursive: true, force: true }).catch(() => {});
  }
}

// Tulis atomik. Di Windows rename bisa gagal sesaat (EPERM/EBUSY) bila berkas sedang dibaca proses
// lain, jadi diulang beberapa kali dan galat aslinya dilempar apa adanya, tidak diubah menjadi pesan lain.
export async function tulisAtomik(file, teks) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await fs.writeFile(tmp, teks, "utf-8");
  for (let i = 0; ; i++) {
    try {
      await fs.rename(tmp, file);
      return;
    } catch (e) {
      if (i < 12 && ["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
        await tidur(25 * (i + 1));
        continue;
      }
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
  }
}

// ---------- daftar pekerjaan per proyek ----------
// Berkas milik sebuah folder adalah sumber kebenaran untuk projectDir pekerjaan di dalamnya, jadi
// projectDir dinormalisasi ke folder itu (menghindari beda huruf besar/kecil atau garis miring).
function normalisasi(dir, data) {
  const ids = new Set();
  const jobs = [];
  for (const j of Array.isArray(data?.jobs) ? data.jobs : []) {
    if (!layakJob(j) || ids.has(j.id)) continue;
    ids.add(j.id);
    jobs.push({ ...j, projectDir: dir });
  }
  return jobs;
}

export async function bacaProyek(dir) {
  dir = path.resolve(dir);
  try {
    return normalisasi(dir, JSON.parse(await fs.readFile(fileJadwal(dir), "utf-8")));
  } catch {
    return [];
  }
}

// Baca-ubah-tulis di bawah kunci. `fn(jobs)` boleh mengubah `jobs` di tempat dan mengembalikan
// { simpan: boolean, nilai }. Berkas tidak ditulis bila simpan=false.
export async function ubahProyek(dir, fn) {
  dir = path.resolve(dir);
  const file = fileJadwal(dir);
  return denganKunci(file, async () => {
    let mentah = null;
    try {
      mentah = JSON.parse(await fs.readFile(file, "utf-8"));
    } catch (e) {
      if (e.code !== "ENOENT") await fs.copyFile(file, `${file}.rusak-${Date.now()}`).catch(() => {});
    }
    const jobs = normalisasi(dir, mentah);
    const { simpan, nilai } = (await fn(jobs)) ?? { simpan: false };
    if (simpan) await tulisAtomik(file, JSON.stringify({ versi: 1, jobs }, null, 2));
    return { nilai, jobs: jobs.map((j) => ({ ...j })) };
  });
}

export async function bacaSemua(dirs) {
  const hasil = await Promise.all(dirs.map((d) => bacaProyek(d)));
  return hasil.flat();
}

// Menentukan perubahan status karena waktu. Mengembalikan null bila tidak ada perubahan.
export function statusBerikut(job, now) {
  if (job.status === "menunggu") {
    const due = waktuJalan(job);
    if (now < due) return null;
    if (now - due > TOLERANSI_MS) return { status: "terlewat", catatan: CATATAN_TERLEWAT, selesai: now };
    return { status: "antre", antreSejak: now };
  }
  if (job.status === "antre" && now - (job.antreSejak ?? now) > BATAS_ANTRE_MS)
    return { status: "terlewat", catatan: CATATAN_ANTRE_BASI, selesai: now };
  return null;
}

// Memindahkan pekerjaan jatuh tempo di SEMUA proyek yang diberikan menjadi antre/terlewat.
// Aman dipanggil bersamaan oleh server dan penjaga (idempoten, di bawah kunci per proyek).
export async function antrekanJatuhTempo(dirs, now = Date.now()) {
  let berubah = 0;
  for (const dir of dirs) {
    const awal = await bacaProyek(dir);
    if (!awal.some((j) => statusBerikut(j, now))) continue; // tanpa kunci bila tidak ada yang perlu diubah
    try {
      const r = await ubahProyek(dir, (jobs) => {
        let n = 0;
        for (const j of jobs) {
          const s = statusBerikut(j, now);
          if (s) {
            Object.assign(j, s);
            n++;
          }
        }
        return { simpan: n > 0, nilai: n };
      });
      berubah += r.nilai;
    } catch (e) {
      console.error(`Jadwal ${dir}: ${e.message}`); // satu proyek bermasalah tidak menghalangi proyek lain
    }
  }
  return berubah;
}

// ---------- registry proyek ----------
export async function bacaRegistry() {
  try {
    const data = JSON.parse(await fs.readFile(fileRegistry(), "utf-8"));
    const hasil = [];
    for (const p of Array.isArray(data.projects) ? data.projects : []) {
      if (typeof p !== "string" || !p) continue;
      const abs = path.resolve(p);
      if (!hasil.some((x) => samaPath(x, abs))) hasil.push(abs);
    }
    return hasil;
  } catch {
    return [];
  }
}

export async function daftarkan(dir) {
  const abs = path.resolve(dir);
  const ada = await bacaRegistry();
  if (ada.some((p) => samaPath(p, abs))) return false;
  return denganKunci(fileRegistry(), async () => {
    const terbaru = await bacaRegistry();
    if (terbaru.some((p) => samaPath(p, abs))) return false;
    terbaru.push(abs);
    await tulisAtomik(fileRegistry(), JSON.stringify({ versi: 1, projects: terbaru }, null, 2));
    return true;
  });
}

// ---------- klaim global: hanya satu pekerjaan berjalan di seluruh proyek ----------
const prosesHidup = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

async function bacaKlaim() {
  try {
    return JSON.parse(await fs.readFile(fileKlaim(), "utf-8"));
  } catch {
    return null;
  }
}

export const klaimHidup = (k, now = Date.now()) =>
  !!k && Number.isInteger(k.pid) && now - (k.denyut ?? 0) < KLAIM_BASI_MS && prosesHidup(k.pid);

export const bacaKlaimAktif = async (now = Date.now()) => {
  const k = await bacaKlaim();
  return klaimHidup(k, now) ? k : null;
};

// Atomik dan idempoten. Mengembalikan { ok:true } bila pekerjaan ini kini milik pemanggil;
// { ok:false, alasan } bila pekerjaan lain sedang berjalan atau pekerjaan ini sudah tidak antre.
export async function klaimJob(dir, id, now = Date.now()) {
  dir = path.resolve(dir);
  return denganKunci(fileKlaim(), async () => {
    const k = await bacaKlaim();
    const milikSendiri = k && k.pid === process.pid && k.id === id && samaPath(k.projectDir, dir);
    if (klaimHidup(k, now) && !milikSendiri) return { ok: false, alasan: "sibuk", pemilik: k };
    const r = await ubahProyek(dir, (jobs) => {
      const j = jobs.find((x) => x.id === id);
      if (!j || j.status !== "antre") return { simpan: false, nilai: false };
      j.status = "berjalan";
      j.mulai = now;
      delete j.catatan;
      return { simpan: true, nilai: true };
    });
    if (!r.nilai) return { ok: false, alasan: "bukan-antre" };
    await tulisAtomik(fileKlaim(), JSON.stringify({ projectDir: dir, id, pid: process.pid, denyut: now }));
    return { ok: true };
  });
}

export async function denyutKlaim(dir, id, now = Date.now()) {
  return denganKunci(fileKlaim(), async () => {
    const k = await bacaKlaim();
    if (!k || k.pid !== process.pid || k.id !== id || !samaPath(k.projectDir, dir)) return false;
    await tulisAtomik(fileKlaim(), JSON.stringify({ ...k, denyut: now }));
    return true;
  });
}

async function lepasKlaim(dir, id) {
  await denganKunci(fileKlaim(), async () => {
    const k = await bacaKlaim();
    if (k && k.id === id && samaPath(k.projectDir, dir)) await fs.rm(fileKlaim(), { force: true });
  });
}

// Mencatat hasil pekerjaan di berkas proyek PEMILIKNYA, lalu melepas klaim global.
export async function selesaiJob(dir, id, status, catatan = "", sessionId = null, now = Date.now()) {
  dir = path.resolve(dir);
  try {
    await ubahProyek(dir, (jobs) => {
      const j = jobs.find((x) => x.id === id);
      if (!j) return { simpan: false };
      j.status = status === "selesai" ? "selesai" : "gagal";
      j.selesai = now;
      j.catatan = catatan;
      if (sessionId) j.sessionId = sessionId;
      return { simpan: true };
    });
  } finally {
    await lepasKlaim(dir, id).catch(() => {});
  }
}

// Pekerjaan berstatus "berjalan" tanpa klaim hidup berarti prosesnya sudah mati: tandai gagal.
// Hanya berdasarkan klaim, bukan karena ada server yang sekadar membuka proyek.
export async function pulihkanTerputus(dirs, now = Date.now()) {
  let n = 0;
  for (const dir of dirs) {
    const awal = await bacaProyek(dir);
    if (!awal.some((j) => j.status === "berjalan")) continue;
    await denganKunci(fileKlaim(), async () => {
      const k = await bacaKlaim();
      const hidup = klaimHidup(k, now);
      const r = await ubahProyek(dir, (jobs) => {
        let c = 0;
        for (const j of jobs) {
          if (j.status !== "berjalan") continue;
          if (hidup && k.id === j.id && samaPath(k.projectDir, dir)) continue;
          j.status = "gagal";
          j.catatan = CATATAN_TERPUTUS;
          j.selesai = now;
          c++;
        }
        return { simpan: c > 0, nilai: c };
      });
      n += r.nilai;
      if (!hidup && k) await fs.rm(fileKlaim(), { force: true }).catch(() => {});
    }).catch((e) => console.error(`Pulihkan ${dir}: ${e.message}`));
  }
  return n;
}

// ---------- migrasi dari berkas global lama ----------
// Idempoten: tiap proyek hanya dimigrasi sekali (penanda .vibe/jadwal-migrasi.json), pekerjaan yang
// sudah ada di proyek tidak digandakan (dedup per proyek+ID), berkas lama dicadangkan dan TIDAK dihapus.
export async function migrasiLegacy(hanyaDir = null) {
  let data;
  try {
    data = JSON.parse(await fs.readFile(fileLegacy(), "utf-8"));
  } catch {
    return 0;
  }
  if (!Array.isArray(data?.jobs)) return 0;
  const grup = new Map();
  for (const j of data.jobs) {
    if (!layakJob(j) || typeof j.projectDir !== "string" || !j.projectDir) continue;
    const dir = path.resolve(j.projectDir);
    if (hanyaDir && !samaPath(dir, hanyaDir)) continue;
    if (!grup.has(kunciPath(dir))) grup.set(kunciPath(dir), { dir, jobs: [] });
    grup.get(kunciPath(dir)).jobs.push(j);
  }
  let total = 0;
  for (const { dir, jobs: lama } of grup.values()) {
    const penanda = path.join(dir, ".vibe", "jadwal-migrasi.json");
    try {
      if (!(await fs.stat(dir).catch(() => null))?.isDirectory()) continue; // folder sudah tidak ada: lewati tanpa galat
      await fs.access(penanda).then(() => { throw Object.assign(new Error("sudah"), { sudah: true }); }, () => {});
      await fs.copyFile(fileLegacy(), `${fileLegacy()}.bak`, fs.constants.COPYFILE_EXCL).catch(() => {}); // EXCL: cadangan pertama dipertahankan
      const r = await ubahProyek(dir, (jobs) => {
        const ids = new Set(jobs.map((j) => j.id));
        let n = 0;
        for (const j of lama)
          if (!ids.has(j.id)) {
            jobs.push({ ...j, projectDir: dir });
            ids.add(j.id);
            n++;
          }
        return { simpan: n > 0, nilai: n };
      });
      await tulisAtomik(penanda, JSON.stringify({ dari: fileLegacy(), waktu: new Date().toISOString(), jumlah: r.nilai }));
      await daftarkan(dir);
      total += r.nilai;
    } catch (e) {
      if (!e.sudah) console.error(`Migrasi jadwal ${dir}: ${e.message}`);
    }
  }
  return total;
}
