import express from "express";
import http from "node:http";
import { WebSocketServer } from "ws";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import { spawn } from "node:child_process";
import net from "node:net";
import { Penjadwal, waktuJalan, TOLERANSI_MS } from "./scheduler.mjs";

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
let PROJECT_DIR = process.env.VIBE_PROJECT_DIR || process.cwd();
const EFFORT = "medium"; // low, medium, high

const PORT = 3000;
const HOST = "127.0.0.1";
const MODE_JADWAL_LATAR = process.env.VIBE_JADWAL_LATAR === "1";
const MODEL_DEFAULT = "Vibe_Code";
// Sesuaikan dengan nama combo/model yang ada di dashboard 9Router Anda.
const DAFTAR_MODEL = [
  "Vibe_Code",
  "kr/claude-sonnet-4.5",
  "kr/claude-haiku-4.5",
  "kr/deepseek-3.2",
  "kr/qwen3-coder-next",
];

async function bacaEnvClaude() {
  const sumber = [
    path.join(os.homedir(), ".claude", "settings.json"),
    path.join(PROJECT_DIR, ".claude", "settings.json"),
    path.join(PROJECT_DIR, ".claude", "settings.local.json"),
  ];
  const env = {};
  for (const f of sumber) {
    try {
      const d = JSON.parse(await fs.readFile(f, "utf-8"));
      Object.assign(env, d.env ?? {});
    } catch {
      // file tidak ada atau bukan JSON valid: lewati
    }
  }
  return { ...process.env, ...env };
}
async function bacaDaftarModel() {
  const env = await bacaEnvClaude();
  const nama = [];
  for (const [k, v] of Object.entries(env)) {
    if (
      /^ANTHROPIC_DEFAULT_[A-Z0-9]+_MODEL$/.test(k) &&
      typeof v === "string" &&
      v.trim()
    )
      nama.push(v.trim());
  }
  return [...new Set(nama)]; // hapus duplikat
}

function ringkasModel(daftar) {
  return { models: daftar.length ? daftar : DAFTAR_MODEL }; // cadangan
}

// ---------- Penyimpanan sesi (per proyek, di folder .vibe) ----------
// Isi percakapan untuk dilanjutkan disimpan sendiri oleh Claude Code (lewat ID sesi).
// Di sini kita hanya mencatat ID + judul sesi, dan riwayat tampilan (pesan & kartu alat).
const MAKS_SESI = 50;
const MAKS_ITEM = 300;
const MAKS_TEKS = 4000;

const folderVibe = () => path.join(PROJECT_DIR, ".vibe");
const fileSesi = () => path.join(folderVibe(), "sesi.json");
const fileRiwayat = (id) => path.join(folderVibe(), "riwayat", `${id}.json`);
// Riwayat sesi pekerjaan terjadwal disimpan terpisah dari sesi biasa: .vibe/jadwal-sesi/<id>.json
const fileJadwalSesi = (dir, id) =>
  path.join(dir, ".vibe", "jadwal-sesi", `${id}.json`);
const idAman = (id) => typeof id === "string" && /^[\w-]{1,64}$/.test(id);

async function bacaSesi() {
  try {
    const d = JSON.parse(await fs.readFile(fileSesi(), "utf-8"));
    return {
      terakhir: d.terakhir ?? null,
      daftar: Array.isArray(d.daftar) ? d.daftar : [],
    };
  } catch {
    return { terakhir: null, daftar: [] };
  }
}

async function tulisSesi(data) {
  await fs.mkdir(path.join(folderVibe(), "riwayat"), { recursive: true });
  await fs.writeFile(fileSesi(), JSON.stringify(data, null, 2), "utf-8");
}

async function catatSesi(id, judul) {
  if (!idAman(id)) return;
  const data = await bacaSesi();
  const ada = data.daftar.find((s) => s.id === id);
  if (ada) ada.waktu = new Date().toISOString();
  else data.daftar.push({ id, judul, waktu: new Date().toISOString() });
  while (data.daftar.length > MAKS_SESI) {
    const lama = data.daftar.shift();
    if (idAman(lama?.id)) await fs.unlink(fileRiwayat(lama.id)).catch(() => {});
  }
  data.terakhir = id;
  await tulisSesi(data);
}

async function bacaRiwayat(id) {
  if (!idAman(id)) return [];
  try {
    const d = JSON.parse(await fs.readFile(fileRiwayat(id), "utf-8"));
    return Array.isArray(d) ? d : [];
  } catch {
    return [];
  }
}

// Riwayat pekerjaan terjadwal disimpan di folder proyek tempat pekerjaan itu dijalankan.
async function bacaRiwayatJadwal(job) {
  if (!idAman(job?.sessionId) || typeof job.projectDir !== "string")
    return null;
  const kandidat = [
    fileJadwalSesi(job.projectDir, job.sessionId),
    // Pekerjaan lama (sebelum folder jadwal-sesi ada) tersimpan di folder riwayat biasa.
    path.join(job.projectDir, ".vibe", "riwayat", `${job.sessionId}.json`),
  ];
  for (const file of kandidat) {
    try {
      const d = JSON.parse(await fs.readFile(file, "utf-8"));
      return Array.isArray(d) ? d : [];
    } catch {
      // coba lokasi berikutnya
    }
  }
  return null;
}

async function tulisRiwayat(id, items, jadwal = false) {
  if (!idAman(id)) return;
  const file = jadwal ? fileJadwalSesi(PROJECT_DIR, id) : fileRiwayat(id);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(items.slice(-MAKS_ITEM)), "utf-8");
}

// Memotong isi yang terlalu panjang (misalnya file besar) agar riwayat tetap ringan.
function ringankan(input) {
  const hasil = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    hasil[k] =
      typeof v === "string" && v.length > MAKS_TEKS
        ? v.slice(0, MAKS_TEKS) + "\n... (dipotong)"
        : v;
  }
  return hasil;
}

// ---------- Lampiran (gambar & file) ----------
const MAKS_LAMPIRAN = 5;
const MAKS_BYTE = 10 * 1024 * 1024; // 10 MB per file
const TIPE_GAMBAR = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

async function simpanLampiran(daftar) {
  const folder = path.join(folderVibe(), "uploads");
  if (!Array.isArray(daftar) || daftar.length === 0)
    return { gambar: [], berkas: [] };
  await fs.mkdir(folder, { recursive: true });
  const gambar = [];
  const berkas = [];
  for (const l of (Array.isArray(daftar) ? daftar : []).slice(
    0,
    MAKS_LAMPIRAN,
  )) {
    if (typeof l?.nama !== "string" || typeof l?.data !== "string") continue;
    const buf = Buffer.from(l.data, "base64");
    if (buf.length === 0 || buf.length > MAKS_BYTE) continue;
    const aman =
      path
        .basename(l.nama)
        .replace(/[^\w.\- ]/g, "_")
        .slice(0, 80) || "berkas";
    const namaFile = `${Date.now()}-${aman}`;
    const jalur = path.join(folder, namaFile);
    await fs.writeFile(jalur, buf);
    const url = `/uploads/${namaFile}`;
    if (TIPE_GAMBAR.has(l.tipe))
      gambar.push({ nama: aman, tipe: l.tipe, data: l.data, url });
    else berkas.push({ nama: aman, path: jalur, url });
  }
  return { gambar, berkas };
}

async function* aliranPrompt(teks, gambar, berkas) {
  let isi = teks;
  if (berkas.length)
    isi +=
      "\n\nBerkas terlampir (baca dengan alat Read):\n" +
      berkas.map((b) => `- ${b.path}`).join("\n");
  yield {
    type: "user",
    message: {
      role: "user",
      content: [
        ...gambar.map((g) => ({
          type: "image",
          source: { type: "base64", media_type: g.tipe, data: g.data },
        })),
        { type: "text", text: isi },
      ],
    },
    parent_tool_use_id: null,
    session_id: "",
  };
}

async function infoClaudeMd() {
  const p = path.join(PROJECT_DIR, "CLAUDE.md");
  try {
    const isi = await fs.readFile(p, "utf-8");
    return {
      ada: true,
      path: p,
      baris: isi.split("\n").length,
      kb: Math.round(Buffer.byteLength(isi, "utf-8") / 1024),
    };
  } catch {
    return { ada: false, path: p, baris: 0, kb: 0 };
  }
}

async function gantiProject(jalur) {
  try {
    const abs = path.resolve(String(jalur || ""));
    const st = await fs.stat(abs);
    if (!st.isDirectory()) return false;
    await migrasiJadwalLama(abs);
    await catatProjectJadwal(abs);
    PROJECT_DIR = abs;
    await penjadwal.gantiFile(path.join(PROJECT_DIR, ".vibe", "jadwal.json"));
    return true;
  } catch {
    return false;
  }
}

async function pindahProjectUntukJadwal(jalur) {
  const abs = path.resolve(String(jalur || ""));
  try {
    const st = await fs.stat(abs);
    if (!st.isDirectory()) return false;
    await migrasiJadwalLama(abs);
    await catatProjectJadwal(abs);
    PROJECT_DIR = abs;
    await penjadwal.gantiFile(path.join(abs, ".vibe", "jadwal.json"));
    return true;
  } catch (error) {
    console.error(`Tidak bisa memuat proyek jadwal ${abs}:`, error.message);
    return false;
  }
}

// ---------- Keamanan: hanya halaman dari komputer ini yang boleh tersambung ----------
function originAman(origin) {
  try {
    const host = new URL(origin).hostname;
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

const app = express();
app.use(express.static(path.join(APP_DIR, "client", "dist")));
// Serve uploaded images so they can be viewed in chat history
app.use("/uploads", express.static(path.join(folderVibe(), "uploads")));
const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: "/ws",
  verifyClient: ({ origin }) => originAman(origin),
});

// ---------- Pekerjaan terjadwal ----------
// Daftar jadwal berada di folder .vibe tiap proyek; guardian memakai registry path pengguna untuk menemukannya.
// Saat jatuh tempo, pekerjaan dijalankan lewat jendela Vibe-App seperti penggunaan biasa,
// tetapi sesi pekerjaan terjadwal punya izin sendiri: semua alat selalu diizinkan otomatis oleh server,
// terpisah dari tombol "Izinkan Semua" di sesi biasa (lihat canUseTool di jalankanPertanyaan).
const FILE_JADWAL = (dir = PROJECT_DIR) => path.join(dir, ".vibe", "jadwal.json");
const FILE_REGISTRY_JADWAL = path.join(os.homedir(), ".vibe-app", "proyek-jadwal.json");
let daftarProyekJadwal = [];
let registriAntre = Promise.resolve();
let antreanGlobalBerjalan = false;
let adaPermintaanAsistenBerjalan = false;

async function bacaRegistryJadwal() {
  try {
    const data = JSON.parse(await fs.readFile(FILE_REGISTRY_JADWAL, "utf-8"));
    return Array.isArray(data.projects) ? [...new Set(data.projects.filter((p) => typeof p === "string").map((p) => path.resolve(p)))] : [];
  } catch { return []; }
}

function tulisRegistryJadwal() {
  const tulis = async () => {
    await fs.mkdir(path.dirname(FILE_REGISTRY_JADWAL), { recursive: true });
    await fs.writeFile(FILE_REGISTRY_JADWAL, JSON.stringify({ versi: 1, projects: daftarProyekJadwal }, null, 2), "utf-8");
  };
  registriAntre = registriAntre.then(tulis, tulis);
  return registriAntre;
}

async function perbaruiRegistryProject(dir) {
  const abs = path.resolve(dir);
  if (!daftarProyekJadwal.includes(abs)) {
    daftarProyekJadwal.push(abs);
    await tulisRegistryJadwal();
  }
}

async function bacaJobsProject(dir) {
  try {
    const data = JSON.parse(await fs.readFile(FILE_JADWAL(dir), "utf-8"));
    return Array.isArray(data.jobs) ? data.jobs.filter((j) => j && j.projectDir && path.resolve(j.projectDir) === path.resolve(dir)) : [];
  } catch { return []; }
}

async function bacaSemuaJadwal() {
  return (await Promise.all(daftarProyekJadwal.map(bacaJobsProject))).flat();
}

async function antrekanSemuaProyek() {
  const now = Date.now();
  for (const dir of daftarProyekJadwal) {
    const file = FILE_JADWAL(dir);
    let data;
    try { data = JSON.parse(await fs.readFile(file, "utf-8")); } catch { continue; }
    if (!Array.isArray(data.jobs)) continue;
    let changed = false;
    for (const job of data.jobs) {
      if (!job || job.status !== "menunggu" || !job.projectDir || path.resolve(job.projectDir) !== dir) continue;
      const due = waktuJalan(job);
      if (now < due) continue;
      if (now - due > TOLERANSI_MS) {
        job.status = "terlewat";
        job.catatan = "Dilewati: Vibe-App tidak aktif pada waktu yang dijadwalkan.";
        job.selesai = now;
      } else {
        job.status = "antre";
        job.antreSejak = now;
      }
      changed = true;
    }
    if (changed) {
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(tmp, JSON.stringify({ ...data, versi: 1 }, null, 2), "utf-8");
      await fs.rename(tmp, file);
    }
  }
}

async function sinkronJadwalGlobal() {
  await antrekanSemuaProyek();
  if (antreanGlobalBerjalan) return;
  antreanGlobalBerjalan = true;
  try {
    const allJobs = await bacaSemuaJadwal();
    const inProgress = allJobs.find((j) => j.status === "berjalan");
    if (inProgress || adaPermintaanAsistenBerjalan) return;
    const jobs = allJobs.filter((j) => j.status === "antre")
      .sort((a, b) => waktuJalan(a) - waktuJalan(b) || String(a.dibuat).localeCompare(String(b.dibuat)));
    const job = jobs[0];
    if (!job) return;
    const now = Date.now();
    if (now - (job.antreSejak ?? now) > 24 * 60 * 60 * 1000) return;
    if (path.resolve(job.projectDir) !== path.resolve(PROJECT_DIR)) {
      if (wss.clients.size) return; // Jangan alihkan konteks sesi pengguna yang sedang terbuka.
      if (!(await pindahProjectUntukJadwal(job.projectDir))) return;
    }
    if (wss.clients.size === 0) bukaJendelaJadwal();
    const ws = [...wss.clients].find((client) => client.readyState === 1);
    if (ws) ws.send(JSON.stringify({ type: "jadwal_mulai", job: { id: job.id } }));
  } finally {
    antreanGlobalBerjalan = false;
  }
}

setInterval(() => sinkronJadwalGlobal().catch((e) => console.error("Sinkron jadwal:", e.message)), 3000).unref();
daftarProyekJadwal = await bacaRegistryJadwal();

async function catatProjectJadwal(dir) {
  try { await perbaruiRegistryProject(dir); }
  catch (e) { console.warn("Gagal memperbarui registry proyek jadwal:", e.message); }
}

async function migrasiJadwalLama(dir) {
  const lama = path.join(os.homedir(), ".vibe-app", "jadwal.json");
  try {
    const data = JSON.parse(await fs.readFile(lama, "utf-8"));
    if (!Array.isArray(data.jobs)) return;
    const cocok = data.jobs.filter((j) => j && typeof j.projectDir === "string" && path.resolve(j.projectDir) === path.resolve(dir));
    if (!cocok.length) return;
    const target = path.join(dir, ".vibe", "jadwal.json");
    let tujuan = { jobs: [] };
    try { tujuan = JSON.parse(await fs.readFile(target, "utf-8")); } catch {}
    const jobs = Array.isArray(tujuan.jobs) ? tujuan.jobs : [];
    const ids = new Set(jobs.map((j) => j.id));
    for (const job of cocok) if (!ids.has(job.id)) jobs.push(job);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify({ versi: 1, jobs }, null, 2), "utf-8");
    await catatProjectJadwal(dir);
  } catch {}
}

await migrasiJadwalLama(PROJECT_DIR);
await catatProjectJadwal(PROJECT_DIR);

const siarkan = (obj) => {
  const s = JSON.stringify(obj);
  for (const c of wss.clients) if (c.readyState === 1) c.send(s);
};

const ringkasJadwal = (j) => ({
  id: j.id,
  judul: j.judul,
  deskripsi: j.deskripsi,
  tanggal: j.tanggal,
  waktu: j.waktu,
  projectDir: j.projectDir,
  status: j.status,
  catatan: j.catatan ?? "",
  mulai: j.mulai,
  selesai: j.selesai,
  adaRiwayat: !!j.sessionId,
});

// Pengaturan yang harus sama di semua jendela (alamat/profil browser berbeda tidak berbagi localStorage).
const FILE_PENGATURAN = path.join(os.homedir(), ".vibe-app", "pengaturan.json");
let izinkanSemuaTersimpan; // undefined = belum pernah disimpan
try {
  const p = JSON.parse(await fs.readFile(FILE_PENGATURAN, "utf-8"));
  if (typeof p.izinkanSemua === "boolean")
    izinkanSemuaTersimpan = p.izinkanSemua;
} catch {
  // belum ada
}
async function simpanPengaturan(izinkanSemua) {
  izinkanSemuaTersimpan = izinkanSemua;
  await fs.mkdir(path.dirname(FILE_PENGATURAN), { recursive: true });
  await fs.writeFile(
    FILE_PENGATURAN,
    JSON.stringify({ izinkanSemua }, null, 2),
    "utf-8",
  );
}

// Server yang dinyalakan di latar belakang tidak mewarisi variabel dari terminal. `node latar.mjs pasang`
// menyimpannya ke berkas ini; di sini hanya variabel yang BELUM diatur yang diisi dari berkas tersebut.
const FILE_ENV = path.join(os.homedir(), ".vibe-app", "env.json");
const KUNCI_ENV = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
];
try {
  const tersimpan = JSON.parse(await fs.readFile(FILE_ENV, "utf-8"));
  for (const k of KUNCI_ENV)
    if (!process.env[k] && typeof tersimpan[k] === "string" && tersimpan[k])
      process.env[k] = tersimpan[k];
} catch {
  // belum ada
}
const petunjukEnv = () =>
  process.env.ANTHROPIC_BASE_URL
    ? ""
    : " Petunjuk: server ini berjalan tanpa ANTHROPIC_BASE_URL, jadi permintaan tidak lewat 9Router. " +
      "Atur variabelnya di terminal, lalu jalankan `node latar.mjs pasang` agar tersimpan.";

if (
  !process.env.ANTHROPIC_BASE_URL ||
  !(process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY)
) {
  console.warn(
    "PERINGATAN: ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN belum diatur di proses ini. " +
      "Saat berjalan di latar belakang, atur permanen dengan `setx` (lihat README) agar pekerjaan terjadwal tidak gagal.",
  );
}

// Jendela yang dibuka server untuk pekerjaan terjadwal: layar penuh, profil Edge tersendiri,
// dan proses itu dicatat agar bisa ditutup server sendiri setelah pekerjaan selesai.
let jendelaJadwal = null; // ChildProcess Edge, hanya bila dibuka oleh server
let terakhirBukaJendela = 0;

function cariEdge() {
  const dasar = [
    process.env["PROGRAMFILES(X86)"],
    process.env.PROGRAMFILES,
    process.env.LOCALAPPDATA,
  ].filter(Boolean);
  for (const d of dasar) {
    const p = path.join(d, "Microsoft", "Edge", "Application", "msedge.exe");
    if (existsSync(p)) return p;
  }
  return null;
}

function bukaJendelaJadwal() {
  const sekarang = Date.now();
  if (sekarang - terakhirBukaJendela < 60_000) return;
  if (jendelaJadwal) return; // sudah dibuka, sedang memuat
  terakhirBukaJendela = sekarang;
  const url = `http://localhost:${PORT}/?jadwal=1`;
  if (process.platform !== "win32") {
    console.log("Pekerjaan terjadwal menunggu. Buka", url);
    return;
  }
  const edge = cariEdge();
  if (!edge) {
    console.error("msedge.exe tidak ditemukan. Buka", url, "secara manual.");
    return;
  }
  const profil = path.join(os.homedir(), ".vibe-app", "edge-profil");
  try {
    const anak = spawn(
      edge,
      [
        `--app=${url}`,
        "--start-fullscreen",
        `--user-data-dir=${profil}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
      { stdio: "ignore", windowsHide: false },
    );
    anak.on("error", (e) => {
      console.error("Gagal membuka jendela:", e.message);
      if (jendelaJadwal === anak) jendelaJadwal = null;
    });
    anak.on("exit", () => {
      if (jendelaJadwal === anak) jendelaJadwal = null;
    });
    jendelaJadwal = anak;
  } catch (e) {
    console.error("Gagal membuka jendela:", e.message);
  }
}

// Menutup jendela yang dibuka server (bukan jendela yang dibuka pengguna sendiri).
function tutupJendelaJadwal(tundaMs = 8000) {
  const anak = jendelaJadwal;
  if (!anak || !anak.pid) return;
  setTimeout(() => {
    if (jendelaJadwal !== anak) return;
    // Batal bila ada pekerjaan lain yang sudah menunggu atau sedang berjalan.
    if (
      penjadwal
        .daftar()
        .some((j) => j.status === "antre" || j.status === "berjalan")
    )
      return;
    jendelaJadwal = null;
    spawn("taskkill", ["/PID", String(anak.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    })
      .on("error", () => anak.kill())
      .unref();
  }, tundaMs);
}

const penjadwal = new Penjadwal({
  file: FILE_JADWAL(),
  onAntre: () => {
    // Semua proyek dijadwalkan oleh sinkronJadwalGlobal; jangan kirim job lokal dua kali.
  },
  onBerubah: () => {
    siarkan({
      type: "jadwal_daftar",
      jobs: penjadwal.daftar().map(ringkasJadwal),
    });
    // Jendela buatan server yang sudah tidak diperlukan (pekerjaan habis atau gagal tanpa sempat diambil) ditutup.
    if (
      jendelaJadwal &&
      !penjadwal
        .daftar()
        .some((j) => j.status === "antre" || j.status === "berjalan")
    )
      tutupJendelaJadwal();
  },
});
await penjadwal.muat();

// Sesi pekerjaan terjadwal tidak boleh muncul di /resume dan tidak menjadi "sesi terakhir".
// Sesi lama yang sudah terlanjur tercatat dikenali dari ID pekerjaan atau judul "Jadwal: ...".
const sesiTerjadwal = (s) =>
  /^Jadwal: /.test(s?.judul ?? "") ||
  penjadwal.daftar().some((j) => j.sessionId && j.sessionId === s?.id);

// ---------- Latar belakang otomatis ----------
// Yang hidup terus hanya "penjaga" ringan (latar.mjs) selama masih ada pekerjaan mendatang.
// Server dan 9Router dinyalakan penjaga menjelang waktu pekerjaan, lalu dimatikan lagi (tidur) setelah
// selesai. Bila tidak ada pekerjaan mendatang sama sekali, penjaga ikut dimatikan.
const PORT_PENGAWAS = 39731; // sama dengan latar.mjs
const IDLE_MS = Number(process.env.VIBE_IDLE_MS) || 60_000;
const TIK_IDLE_MS = Number(process.env.VIBE_TIK_IDLE_MS) || 15_000;
const SIAGA_MS = 3 * 60_000; // pekerjaan yang jatuh tempo dalam waktu ini = server jangan ditidurkan
const latarDidukung =
  process.platform === "win32" || process.env.VIBE_LATAR_PAKSA === "1";

const portAktif = (port) =>
  new Promise((selesai) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    const akhir = (ok) => {
      s.destroy();
      selesai(ok);
    };
    s.setTimeout(800, () => akhir(false));
    s.once("connect", () => akhir(true));
    s.once("error", () => akhir(false));
  });

function jalankanLatar(perintah) {
  spawn(process.execPath, [path.join(APP_DIR, "latar.mjs"), perintah], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  })
    .on("error", (e) => console.error("latar.mjs:", e.message))
    .unref();
}

const adaPekerjaanBerjalan = () =>
  penjadwal
    .daftar()
    .some((j) => j.status === "antre" || j.status === "berjalan");
const adaPekerjaanMenunggu = () =>
  penjadwal.daftar().some((j) => j.status === "menunggu");
const adaPekerjaanDekat = () =>
  penjadwal
    .daftar()
    .some(
      (j) => j.status === "menunggu" && waktuJalan(j) - Date.now() <= SIAGA_MS,
    );

// Mengembalikan true bila penjaga baru saja diaktifkan (sebelumnya mati).
async function aktifkanLatar() {
  if (!latarDidukung) return false;
  const sudahAktif = await portAktif(PORT_PENGAWAS);
  jalankanLatar("pasang"); // idempoten: memperbarui pendaftaran login dan memastikan penjaga hidup
  return !sudahAktif;
}

let idleSejak = null;
async function periksaIdle() {
  if (
    !latarDidukung ||
    adaPekerjaanBerjalan() ||
    adaPekerjaanDekat() ||
    wss.clients.size > 0
  ) {
    idleSejak = null;
    return;
  }
  if (!(await portAktif(PORT_PENGAWAS))) {
    idleSejak = null; // penjaga tidak aktif: tidak ada yang perlu ditidurkan atau dimatikan
    return;
  }
  idleSejak ??= Date.now();
  if (Date.now() - idleSejak >= IDLE_MS) {
    idleSejak = null;
    if (adaPekerjaanMenunggu()) {
      console.log(
        "Tidak ada pekerjaan dalam waktu dekat dan tidak ada jendela terbuka: server dan 9Router ditidurkan.",
      );
      jalankanLatar("tidur");
    } else {
      console.log(
        "Tidak ada pekerjaan mendatang dan tidak ada jendela terbuka: mematikan semuanya.",
      );
      jalankanLatar("matikan");
    }
  }
}
setInterval(() => periksaIdle().catch(() => {}), TIK_IDLE_MS).unref();
if (MODE_JADWAL_LATAR) {
  setInterval(() => sinkronJadwalGlobal().catch((e) => console.error("Sinkron jadwal:", e.message)), 3000).unref();
}

wss.on("connection", (ws) => {
  let sessionId = null;
  let judulSesi = "";
  let riwayat = [];
  let sedangJalan = null; // AbortController untuk permintaan yang sedang berjalan
  let jadwalAktif = false;
  const menunggu = new Map();
  const kirim = (obj) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(obj));
  };

  const tolakSemuaIzin = () => {
    for (const jawab of menunggu.values()) jawab(false);
    menunggu.clear();
  };

  async function muatSesiTerakhir(awalan = "") {
    const data = await bacaSesi();
    let sesi = data.daftar.find((s) => s.id === data.terakhir);
    if (sesi && sesiTerjadwal(sesi))
      sesi = data.daftar
        .filter((s) => !sesiTerjadwal(s))
        .sort((a, b) => String(b.waktu).localeCompare(String(a.waktu)))[0];
    if (sesi) {
      sessionId = sesi.id;
      judulSesi = sesi.judul;
      riwayat = await bacaRiwayat(sesi.id);
    } else {
      sessionId = null;
      judulSesi = "";
      riwayat = [];
    }
    const pesan = [
      awalan,
      sesi
        ? `Melanjutkan sesi terakhir: ${sesi.judul}\nKetik /new untuk sesi baru atau /resume untuk memilih sesi lain.`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    kirim({
      type: "riwayat",
      items: riwayat,
      pesan,
      judulSesi: judulSesi || "",
    });
  }

  ws.on("close", () => {
    tolakSemuaIzin();
    sedangJalan?.abort();
    if (!jadwalAktif) adaPermintaanAsistenBerjalan = false;
  });

  // Muat sesi terakhir dulu, baru kirim init agar client langsung dapat riwayat
  const siap = (async () => {
    await muatSesiTerakhir();
    const daftar = await bacaDaftarModel();
    kirim({
      type: "init",
      project: PROJECT_DIR,
      ...ringkasModel(daftar),
      aplikasiSendiri: PROJECT_DIR === APP_DIR,
      izinkanSemua: izinkanSemuaTersimpan,
    });
    kirim({
      type: "jadwal_daftar",
      jobs: penjadwal.daftar().map(ringkasJadwal),
    });
    for (const j of penjadwal.antre())
      kirim({ type: "jadwal_mulai", job: { id: j.id } });
  })();

  // Menjalankan satu permintaan ke asisten. `jadwal` diisi bila berasal dari pekerjaan terjadwal,
  // dan `acAwal` adalah AbortController yang sudah dipasang saat pekerjaan diambil.
  async function jalankanPertanyaan(data, jadwal = null, acAwal = null) {
    const { prompt = "", model, lampiran, effort } = data;
    const effortLevel = ["low", "medium", "high"].includes(effort)
      ? effort
      : EFFORT;
    const adaLampiran = Array.isArray(lampiran) && lampiran.length > 0;
    if (typeof prompt !== "string" || (!prompt.trim() && !adaLampiran)) return;
    if (sedangJalan && sedangJalan !== acAwal) return;

    const ac = acAwal ?? new AbortController();
    sedangJalan = ac;
    if (jadwal) jadwalAktif = true;
    adaPermintaanAsistenBerjalan = true;
    let hasil = { status: "selesai", catatan: "" };
    const mulaiRespons = Date.now();
    const teks = prompt.trim() || "Tolong lihat lampiran ini.";
    if (!sessionId && !jadwal)
      judulSesi = teks.replace(/\s+/g, " ").slice(0, 60);

    try {
      const { gambar, berkas } = await simpanLampiran(lampiran);
      riwayat.push({
        k: "saya",
        teks: prompt.trim(),
        lampiran: [...gambar, ...berkas].map((l) => ({
          nama: l.nama,
          tipe: l.tipe,
          url: l.url,
        })),
      });

      for await (const msg of query({
        prompt: aliranPrompt(teks, gambar, berkas),
        options: {
          model: model || MODEL_DEFAULT,
          effort: effortLevel,
          env: { ...process.env, CLAUDE_CODE_EFFORT_LEVEL: effortLevel },
          cwd: PROJECT_DIR,
          abortController: ac,
          permissionMode: "default",
          includePartialMessages: true,
          resume: sessionId ?? undefined,
          // Sesi pekerjaan terjadwal selalu mengizinkan semua alat (tanpa menunggu klik),
          // terlepas dari tombol "Izinkan Semua" di sesi biasa.
          canUseTool: (namaAlat, input) =>
            jadwal
              ? Promise.resolve({ behavior: "allow", updatedInput: input })
              : new Promise((selesai) => {
                  const id = randomUUID();
                  menunggu.set(id, (izinkan) =>
                    selesai(
                      izinkan
                        ? { behavior: "allow", updatedInput: input }
                        : {
                            behavior: "deny",
                            message: "Ditolak oleh pengguna.",
                          },
                    ),
                  );
                  kirim({ type: "izin", id, alat: namaAlat, input });
                }),
        },
      })) {
        if (msg.session_id) sessionId = msg.session_id;

        if (
          msg.type === "result" &&
          (msg.is_error === true ||
            String(msg.subtype ?? "").startsWith("error"))
        ) {
          hasil = {
            status: "gagal",
            catatan:
              String(
                msg.result ?? msg.subtype ?? "Asisten melaporkan galat.",
              ).slice(0, 500) + petunjukEnv(),
          };
        }

        if (msg.type === "stream_event") {
          const ev = msg.event;
          if (
            ev.type === "content_block_start" &&
            ev.content_block?.type === "thinking"
          ) {
            kirim({ type: "status", label: "Berpikir" });
          }
          if (
            ev.type === "content_block_delta" &&
            ev.delta?.type === "text_delta"
          ) {
            const akhir = riwayat[riwayat.length - 1];
            if (akhir?.k === "ai") akhir.teks += ev.delta.text;
            else riwayat.push({ k: "ai", teks: ev.delta.text });
            kirim({ type: "text", text: ev.delta.text });
          }
        }

        if (msg.type === "assistant") {
          for (const b of msg.message.content) {
            if (b.type === "tool_use") {
              riwayat.push({
                k: "alat",
                id: b.id,
                nama: b.name,
                input: ringankan(b.input),
                selesai: false,
                galat: false,
              });
              kirim({ type: "tool", id: b.id, nama: b.name, input: b.input });
            }
          }
        }

        if (msg.type === "user" && Array.isArray(msg.message?.content)) {
          for (const b of msg.message.content) {
            if (b.type === "tool_result") {
              const t = riwayat.find(
                (x) => x.k === "alat" && x.id === b.tool_use_id,
              );
              if (t) {
                t.selesai = true;
                t.galat = !!b.is_error;
              }
              kirim({
                type: "tool_result",
                id: b.tool_use_id,
                galat: !!b.is_error,
              });
            }
          }
        }
      }
    } catch (e) {
      if (!ac.signal.aborted) {
        riwayat.push({ k: "info", teks: "[error] " + String(e) });
        kirim({ type: "error", message: String(e) });
        hasil = {
          status: "gagal",
          catatan: String(e).slice(0, 500) + petunjukEnv(),
        };
      } else {
        hasil = {
          status: "gagal",
          catatan: "Dihentikan: tombol berhenti ditekan atau jendela ditutup.",
        };
      }
    } finally {
      sedangJalan = null;
      if (jadwal) jadwalAktif = false;
      adaPermintaanAsistenBerjalan = false;
      for (const x of riwayat) {
        if (x.k === "alat" && !x.selesai) {
          x.selesai = true;
          x.galat = true;
        }
      }
      if (sessionId) {
        try {
          if (!jadwal) await catatSesi(sessionId, judulSesi);
          const indeksJawaban = riwayat.findLastIndex((item) => item.k === "ai");
          if (indeksJawaban >= 0) {
            riwayat[indeksJawaban] = {
              ...riwayat[indeksJawaban],
              durasiDetik: Math.floor((Date.now() - mulaiRespons) / 1000),
            };
          }
          await tulisRiwayat(sessionId, riwayat, !!jadwal);
          // Kirim update judul sesi ke client
          kirim({ type: "session_title", judul: judulSesi });
        } catch (e) {
          console.error("Gagal menyimpan sesi:", e.message);
        }
      }
      kirim({ type: "done" });
      if (jadwal) {
        if (hasil.status === "selesai") {
          const jawaban =
            [...riwayat].reverse().find((x) => x.k === "ai")?.teks ?? "";
          hasil.catatan = jawaban.replace(/\s+/g, " ").trim().slice(0, 300);
        }
        await penjadwal
          .selesai(jadwal.id, hasil.status, hasil.catatan, sessionId)
          .catch((e) =>
            console.error("Gagal mencatat hasil jadwal:", e.message),
          );
        kirim({
          type: "jadwal_selesai",
          id: jadwal.id,
          judul: jadwal.judul,
          status: hasil.status,
          catatan: hasil.catatan,
          tutupJendela: penjadwal.antre().length === 0 && !!jendelaJadwal,
        });
        if (penjadwal.antre().length === 0) tutupJendelaJadwal();
      }
    }
  }

  ws.on("message", async (raw) => {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    await siap;

    if (data.type === "izin") {
      menunggu.get(data.id)?.(!!data.izinkan);
      menunggu.delete(data.id);
      return;
    }

    if (data.type === "stop") {
      tolakSemuaIzin();
      sedangJalan?.abort();
      return;
    }

    if (data.type === "reset") {
      if (sedangJalan) return;
      sessionId = null;
      judulSesi = "";
      riwayat = [];
      const d = await bacaSesi();
      if (d.terakhir !== null) {
        d.terakhir = null;
        await tulisSesi(d).catch(() => {});
      }
      kirim({ type: "riwayat", items: [], pesan: "", judulSesi: "" });
      return;
    }

    if (data.type === "pengaturan") {
      if (typeof data.izinkanSemua === "boolean")
        await simpanPengaturan(data.izinkanSemua).catch(() => {});
      return;
    }

    if (data.type === "jadwal_jalan") {
      // Sedang sibuk: biarkan tetap antre, tawaran dikirim lagi pada tik berikutnya.
      if (sedangJalan) return;
      let job = penjadwal.ambil(String(data.id));
      if (!job) job = (await bacaJobsProject(PROJECT_DIR)).find((item) => item.id === String(data.id));
      if (!job || job.status !== "antre") return;
      if (path.resolve(job.projectDir) !== path.resolve(PROJECT_DIR)) {
        if (wss.clients.size > 1 || !await pindahProjectUntukJadwal(job.projectDir)) return;
        job = penjadwal.ambil(job.id);
      }
      if (!job || !penjadwal.klaim(job.id)) return;
      const ac = new AbortController();
      sedangJalan = ac;
      const gagalMulai = async (catatan) => {
        sedangJalan = null;
        await penjadwal.selesai(job.id, "gagal", catatan).catch(() => {});
        kirim({
          type: "jadwal_selesai",
          id: job.id,
          judul: job.judul,
          status: "gagal",
          catatan,
          tutupJendela: penjadwal.antre().length === 0 && !!jendelaJadwal,
        });
      };
      if (path.resolve(PROJECT_DIR) !== path.resolve(job.projectDir) && !(await pindahProjectUntukJadwal(job.projectDir)))
        return gagalMulai(`Folder proyek tidak ditemukan atau tidak bisa dibuka: ${job.projectDir}`);
      sessionId = null;
      judulSesi = `Jadwal: ${job.judul}`.slice(0, 60);
      riwayat = [];
      kirim({
        type: "command_result",
        command: "project_change",
        data: {
          success: true,
          path: PROJECT_DIR,
          aplikasiSendiri: PROJECT_DIR === APP_DIR,
        },
      });
      kirim({
        type: "riwayat",
        items: [{ k: "saya", teks: job.deskripsi }],
        pesan: `Menjalankan pekerjaan terjadwal: ${job.judul}`,
        judulSesi,
        sesiJadwal: true,
      });
      kirim({ type: "jadwal_dimulai", id: job.id, judul: job.judul });
      await jalankanPertanyaan(
        { prompt: job.deskripsi, model: data.model, effort: data.effort },
        job,
        ac,
      );
      return;
    }

    if (data.type === "command") {
      const { command, arg } = data;
      const balas = (isi) =>
        kirim({ type: "command_result", command, data: isi });

      if (command === "memory_info") {
        balas(await infoClaudeMd());
      } else if (command === "model_list") {
        kirim({
          type: "models",
          ...ringkasModel(await bacaDaftarModel()),
          buka: arg === "buka",
        });
      } else if (command === "tools_list") {
        balas({
          tools: [
            { name: "Read", description: "Membaca isi file proyek." },
            {
              name: "Glob",
              description: "Mencari file berdasarkan pola nama.",
            },
            { name: "Grep", description: "Mencari teks di dalam file proyek." },
            {
              name: "Edit",
              description: "Mengubah bagian tertentu pada file.",
            },
            { name: "Write", description: "Membuat atau menulis ulang file." },
            { name: "Bash", description: "Menjalankan perintah terminal." },
            { name: "WebSearch", description: "Mencari informasi di web." },
            { name: "WebFetch", description: "Membaca halaman web." },
          ],
          note: "Mode Izinkan Semua menyetujui permintaan izin tool otomatis. Tool yang diaktifkan tetap mengikuti konfigurasi server.",
        });
      } else if (command === "project_current") {
        balas({ path: PROJECT_DIR });
      } else if (command === "session_list") {
        const d = await bacaSesi();
        balas({
          daftar: d.daftar.filter((s) => !sesiTerjadwal(s)).reverse(),
          aktif: sessionId,
        });
      } else if (command === "session_resume") {
        if (sedangJalan) return balas({ success: false, sibuk: true });
        const d = await bacaSesi();
        const sesi = d.daftar.find((s) => s.id === arg.id);
        if (!sesi) return balas({ success: false });

        // Update judul jika disediakan
        if (arg.judul && typeof arg.judul === "string" && arg.judul.trim()) {
          sesi.judul = arg.judul.trim().slice(0, 120);
          sesi.waktu = new Date().toISOString(); // Update waktu saat edit judul
        }

        sessionId = sesi.id;
        judulSesi = sesi.judul;
        riwayat = await bacaRiwayat(sesi.id);
        d.terakhir = sesi.id;

        // Simpan perubahan judul ke file
        await tulisSesi(d).catch(() => {});

        kirim({
          type: "riwayat",
          items: riwayat,
          pesan: arg.judul
            ? `Judul diubah menjadi: ${sesi.judul}`
            : `Melanjutkan sesi: ${sesi.judul}`,
          judulSesi: sesi.judul,
        });
        balas({ success: true });
      } else if (command === "session_terakhir") {
        // Keluar dari sesi pekerjaan terjadwal: kembali ke sesi biasa terakhir.
        if (sedangJalan) return balas({ success: false, sibuk: true });
        await muatSesiTerakhir();
        balas({ success: true });
      } else if (command === "jadwal_riwayat") {
        const job = penjadwal.ambil(String(arg));
        if (!job)
          return balas({ ok: false, galat: "Pekerjaan tidak ditemukan." });
        const items = await bacaRiwayatJadwal(job);
        if (!items)
          return balas({
            ok: false,
            galat: "Riwayat pekerjaan ini tidak ditemukan.",
          });
        balas({ ok: true, job: ringkasJadwal(job), items });
      } else if (command === "jadwal_simpan") {
        try {
          const hasil = await penjadwal.simpan(arg, PROJECT_DIR);
          if (hasil.ok) await catatProjectJadwal(PROJECT_DIR);
          if (hasil.ok && (await aktifkanLatar()))
            kirim({
              type: "latar",
              pesan:
                "Penjaga jadwal (ringan) diaktifkan otomatis. Vibe-App dan 9Router hanya dinyalakan saat ada pekerjaan, lalu dimatikan lagi. Penjaga ikut mati setelah semua pekerjaan selesai.",
            });
          balas(hasil);
        } catch (e) {
          balas({ ok: false, galat: "Gagal menyimpan jadwal: " + e.message });
        }
      } else if (command === "jadwal_hapus") {
        try {
          const job = penjadwal.ambil(String(arg));
          const hasil = await penjadwal.hapus(String(arg));
          if (hasil.ok && idAman(job?.sessionId) && job.projectDir)
            for (const file of [
              fileJadwalSesi(job.projectDir, job.sessionId),
              path.join(
                job.projectDir,
                ".vibe",
                "riwayat",
                `${job.sessionId}.json`,
              ),
            ])
              await fs.unlink(file).catch(() => {});
          balas(hasil);
        } catch (e) {
          balas({ ok: false, galat: "Gagal menghapus jadwal: " + e.message });
        }
      } else if (command === "project_change") {
        if (sedangJalan) return balas({ success: false, sibuk: true });
        const success = await gantiProject(arg);
        balas({
          success,
          path: PROJECT_DIR,
          aplikasiSendiri: PROJECT_DIR === APP_DIR,
        });
        if (success)
          await muatSesiTerakhir(`Folder proyek diganti ke: ${PROJECT_DIR}`);
      }
      return;
    }

    await jalankanPertanyaan(data);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Buka http://localhost:${PORT}`);
  console.log("Folder kerja asisten:", PROJECT_DIR);
  penjadwal.mulai();
});
