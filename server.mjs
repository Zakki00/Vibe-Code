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
import { AsyncLocalStorage } from "node:async_hooks";
import { Penjadwal } from "./scheduler.mjs";
import * as jadwalStore from "./jadwal-store.mjs";

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
let PROJECT_DIR = process.env.VIBE_PROJECT_DIR || process.cwd();
const EFFORT = "medium"; // low, medium, high

// Folder proyek untuk SATU permintaan. Pekerjaan terjadwal dijalankan di dalam konteks proyeknya sendiri
// (konteksProyek.run), sehingga tidak perlu mengubah PROJECT_DIR (proyek yang sedang dipakai pengguna di UI).
const konteksProyek = new AsyncLocalStorage();
const projDir = () => konteksProyek.getStore()?.dir ?? PROJECT_DIR;

const PORT = 3000;
const HOST = "127.0.0.1";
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
    path.join(projDir(), ".claude", "settings.json"),
    path.join(projDir(), ".claude", "settings.local.json"),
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

const folderVibe = () => path.join(projDir(), ".vibe");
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

// Simpan judul AI hanya jika sesi masih memakai judul sementara; jangan menimpa
// perubahan yang mungkin sudah dibuat pengguna saat permintaan judul berjalan.
async function perbaruiJudulSesi(id, judulSementara, judulBaru) {
  if (!idAman(id) || !judulBaru) return false;
  const data = await bacaSesi();
  const sesi = data.daftar.find((s) => s.id === id);
  if (!sesi || sesi.judul !== judulSementara) return false;
  sesi.judul = judulBaru;
  sesi.waktu = new Date().toISOString();
  await tulisSesi(data);
  return true;
}

function rapikanJudulSesi(teks) {
  let judul = String(teks ?? "")
    .split(/\r?\n/, 1)[0]
    .replace(/^\s*[-*#]+\s*/, "")
    .replace(/^(judul|title)\s*:\s*/i, "")
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (judul.length > 60) {
    const potong = judul.slice(0, 60);
    const batasKata = potong.lastIndexOf(" ");
    judul = potong.slice(0, batasKata > 35 ? batasKata : 60).trim();
  }
  return judul;
}

async function buatJudulSesiDenganAI({ prompt, lampiran = [], model, dir }) {
  const namaLampiran = lampiran
    .map((item) => item?.nama)
    .filter((nama) => typeof nama === "string" && nama.trim())
    .join(", ");
  const isiPrompt = [
    prompt.trim(),
    namaLampiran ? `Lampiran pengguna: ${namaLampiran}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  let hasil = "";

  // Panggilan singkat tanpa alat dan tanpa sesi persisten: hanya menghasilkan judul,
  // tidak membaca atau mengubah berkas proyek dan tidak membuat sesi /resume baru.
  for await (const msg of query({
    prompt: isiPrompt,
    options: {
      model: model || MODEL_DEFAULT,
      effort: "low",
      maxTurns: 1,
      tools: [],
      settingSources: [],
      persistSession: false,
      permissionMode: "dontAsk",
      cwd: dir,
      env: { ...(await bacaEnvClaude()), CLAUDE_CODE_EFFORT_LEVEL: "low" },
      systemPrompt:
        "Buat judul sesi singkat berdasarkan inti pesan pertama pengguna. Kembalikan hanya judul polos, tanpa tanda kutip, label, daftar, atau penjelasan. Gunakan bahasa pesan pengguna. Utamakan tindakan atau topik utama, bukan kalimat pembuka. Panjang maksimal 60 karakter dan idealnya 3 sampai 8 kata.",
    },
  })) {
    if (msg.type === "result" && msg.subtype === "success" && !msg.is_error)
      hasil = msg.result;
  }
  return rapikanJudulSesi(hasil);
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
  const file = jadwal ? fileJadwalSesi(projDir(), id) : fileRiwayat(id);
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
  const p = path.join(projDir(), "CLAUDE.md");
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

// Memeriksa folder proyek dan mendaftarkannya (registry jadwal). TIDAK mengubah proyek jendela mana pun:
// tiap jendela (koneksi WebSocket) menyimpan proyeknya sendiri di `ctx.dir`. Mengembalikan jalur absolut atau null.
// PROJECT_DIR hanyalah proyek bawaan untuk jendela baru yang tidak menyebut proyeknya.
async function gantiProject(jalur) {
  try {
    const abs = path.resolve(String(jalur || ""));
    const st = await fs.stat(abs);
    if (!st.isDirectory()) return null;
    await jadwalStore.migrasiLegacy(abs);
    await jadwalStore
      .daftarkan(abs)
      .catch((e) =>
        console.warn("Gagal memperbarui registry proyek jadwal:", e.message),
      );
    return abs;
  } catch (e) {
    console.error(`Tidak bisa mengganti proyek ke ${jalur}: ${e.message}`);
    return null;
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
app.use("/uploads", async (req, res, next) => {
  const dirs = [
    ...new Set([PROJECT_DIR, ...(await daftarProyekJadwal().catch(() => []))]),
  ];
  let i = 0;
  const coba = () =>
    i >= dirs.length
      ? next()
      : express.static(path.join(dirs[i++], ".vibe", "uploads"))(
          req,
          res,
          coba,
        );
  coba();
});
const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: "/ws",
  verifyClient: ({ origin }) => originAman(origin),
});

// ---------- Pekerjaan terjadwal ----------
// Daftar jadwal tiap proyek ada di <proyek>/.vibe/jadwal.json; registry ~/.vibe-app/proyek-jadwal.json
// mencatat proyek mana saja yang perlu dilihat. Semua baca/tulis lewat jadwal-store.mjs (dikunci lintas proses
// dan selalu membawa folder proyeknya sendiri). Saat jatuh tempo, pekerjaan dari proyek mana pun diantrekan
// global dan dijalankan SATU per satu (klaim global), di jendela Vibe-App seperti penggunaan biasa.
// Sesi pekerjaan terjadwal punya izin sendiri: semua alat selalu diizinkan otomatis oleh server,
// terpisah dari tombol "Izinkan Semua" di sesi biasa (lihat canUseTool di jalankanPertanyaan).
const sibukWs = new Set(); // koneksi yang sedang menjalankan permintaan asisten (per koneksi, bukan flag global)
let sinkronBerjalan = false;
let terakhirDibawaKeDepan = ""; // pekerjaan terakhir yang jendelanya sudah dinaikkan ke depan
const klienJendelaJadwal = new Set(); // koneksi dari jendela khusus yang dibuka otomatis untuk jadwal
const semuaPenjadwal = new Set(); // satu Penjadwal (tampilan jadwal) per jendela yang tersambung

async function daftarProyekJadwal() {
  const daftar = await jadwalStore.bacaRegistry();
  if (!daftar.some((p) => jadwalStore.samaPath(p, PROJECT_DIR)))
    daftar.push(path.resolve(PROJECT_DIR));
  return daftar;
}

// Peringatan lunak (tidak menolak simpan): pekerjaan lain, di proyek mana pun, yang waktunya berdekatan
// akan berbagi satu antrean global, jadi salah satunya menunggu giliran.
const JENDELA_BENTROK_MS = 5 * 60 * 1000;
async function peringatanBentrok(job) {
  if (!job) return null;
  const semua = await jadwalStore.bacaSemua(await daftarProyekJadwal());
  const lain = semua
    .filter(
      (j) =>
        jadwalStore.AKTIF.includes(j.status) &&
        !(
          j.id === job.id && jadwalStore.samaPath(j.projectDir, job.projectDir)
        ) &&
        Math.abs(jadwalStore.waktuJalan(j) - jadwalStore.waktuJalan(job)) <=
          JENDELA_BENTROK_MS,
    )
    .sort((a, b) => jadwalStore.waktuJalan(a) - jadwalStore.waktuJalan(b));
  if (!lain.length) return null;
  const nama = (j) =>
    jadwalStore.samaPath(j.projectDir, job.projectDir)
      ? "proyek ini"
      : `proyek ${path.basename(j.projectDir)}`;
  const sebut = lain
    .slice(0, 3)
    .map((j) => `"${j.judul}" di ${nama(j)} pukul ${j.waktu}`)
    .join(", ");
  const sisa = lain.length > 3 ? ` dan ${lain.length - 3} lainnya` : "";
  return `Ada pekerjaan lain berdekatan: ${sebut}${sisa}. Hanya satu pekerjaan berjalan sekaligus, jadi pekerjaan ini akan menunggu giliran.`;
}

async function ringkasanGlobal() {
  const jobs = await jadwalStore.bacaSemua(await daftarProyekJadwal());
  const now = Date.now();
  return {
    antreAtauBerjalan: jobs.some(
      (j) => j.status === "antre" || j.status === "berjalan",
    ),
    menunggu: jobs.some((j) => j.status === "menunggu"),
    dekat: jobs.some(
      (j) =>
        j.status === "menunggu" && jadwalStore.waktuJalan(j) - now <= SIAGA_MS,
    ),
  };
}

// Koordinator antrean: menandai yang jatuh tempo di semua proyek, memulihkan yang terputus, lalu
// menawarkan pekerjaan antre paling awal ke satu jendela yang sedang tidak sibuk. Tidak mengubah PROJECT_DIR.
async function sinkronJadwalGlobal() {
  if (sinkronBerjalan) return;
  sinkronBerjalan = true;
  try {
    const dirs = await daftarProyekJadwal();
    await jadwalStore.antrekanJatuhTempo(dirs);
    await jadwalStore.pulihkanTerputus(dirs);
    for (const tampilan of semuaPenjadwal)
      await tampilan.segarkan().catch(() => {}); // tiap jendela melihat proyeknya sendiri
    const jobs = await jadwalStore.bacaSemua(dirs);
    if (!jobs.some((j) => j.status === "antre" || j.status === "berjalan")) {
      if (jendelaJadwal) tutupJendelaJadwal();
      return;
    }
    if (jobs.some((j) => j.status === "berjalan")) return; // satu pekerjaan berjalan global
    const berikut = jobs
      .filter((j) => j.status === "antre")
      .sort(
        (a, b) =>
          jadwalStore.waktuJalan(a) - jadwalStore.waktuJalan(b) ||
          (a.dibuat ?? 0) - (b.dibuat ?? 0),
      )[0];
    if (!berikut) return;
    // Kerjakan lewat jendela jadwal otomatis, bukan jendela Vibe-App yang sedang dipakai pengguna.
    // Jika tidak ada jendela khusus yang tersambung, buka satu; koneksinya akan meminta antrean lagi saat siap.
    const tersambung = [...klienJendelaJadwal].filter(
      (c) => c.readyState === 1,
    );
    const klienJadwal = tersambung.find((c) => !sibukWs.has(c));
    if (!klienJadwal) {
      // Buka jendela baru hanya bila TIDAK ada jendela jadwal yang tersambung; kalau ada tetapi sibuk, tunggu.
      if (tersambung.length === 0) bukaJendelaJadwal();
      return;
    }
    klienJadwal.send(
      JSON.stringify({
        type: "jadwal_mulai",
        job: { id: berikut.id, projectDir: berikut.projectDir },
      }),
    );
    // Naikkan jendela khusus ke depan agar pengguna melihat pekerjaan berjalan.
    const kunciJob = `${berikut.projectDir}|${berikut.id}`;
    if (kunciJob !== terakhirDibawaKeDepan) {
      terakhirDibawaKeDepan = kunciJob;
      bawaJendelaJadwalKeDepan();
    }
  } finally {
    sinkronBerjalan = false;
  }
}

const jadwalkanSinkron = () =>
  sinkronJadwalGlobal().catch((e) =>
    console.error("Sinkron jadwal:", e.message),
  );

await jadwalStore.migrasiLegacy();
await jadwalStore
  .daftarkan(PROJECT_DIR)
  .catch((e) =>
    console.warn("Gagal memperbarui registry proyek jadwal:", e.message),
  );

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
  model: j.model ?? "",
  effort: j.effort ?? "",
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
  if (process.env.VIBE_EDGE_PATH) return process.env.VIBE_EDGE_PATH; // untuk uji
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

// Windows tidak mengizinkan proses latar belakang (server yang dinyalakan penjaga) merebut fokus, sehingga
// jendela Edge sering terbuka tersembunyi di belakang jendela lain atau hanya berkedip di bilah tugas,
// padahal halamannya sudah termuat dan pekerjaan berjalan. Skrip PowerShell ini mencari jendela utama
// Edge milik profil jadwal lalu memulihkan, menaikkannya ke paling depan, dan memberinya fokus.
const SKRIP_KE_DEPAN = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class VibeWin {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, int flags, UIntPtr extra);
}
"@
for ($i = 0; $i -lt 40; $i++) {
  $p = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" |
    Where-Object { $_.CommandLine -like '*jadwal=1*' -and $_.CommandLine -notlike '*--type=*' } |
    Select-Object -First 1
  if ($p) {
    $h = (Get-Process -Id $p.ProcessId).MainWindowHandle
    if ($h -ne [IntPtr]::Zero) {
      [VibeWin]::ShowWindow($h, 9) | Out-Null
      [VibeWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
      [VibeWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
      [VibeWin]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 3) | Out-Null
      [VibeWin]::SetWindowPos($h, [IntPtr](-2), 0, 0, 0, 0, 3) | Out-Null
      [VibeWin]::SetForegroundWindow($h) | Out-Null
      Write-Output 'ok'
      exit 0
    }
  }
  Start-Sleep -Milliseconds 500
}
Write-Output 'tidak-ditemukan'
exit 1
`;

function bawaJendelaJadwalKeDepan() {
  if (process.platform !== "win32") return;
  const kode = Buffer.from(SKRIP_KE_DEPAN, "utf16le").toString("base64");
  const ps = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-EncodedCommand",
      kode,
    ],
    { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
  );
  let keluaran = "";
  ps.stdout.on("data", (d) => (keluaran += d));
  ps.on("error", (e) =>
    console.error("Gagal membawa jendela ke depan:", e.message),
  );
  ps.on("exit", () =>
    console.log(
      keluaran.includes("ok")
        ? "Jendela jadwal sudah dibawa ke depan."
        : "Jendela jadwal Edge tidak ditemukan untuk dibawa ke depan.",
    ),
  );
}

// Setelah membuka jendela, server menunggu sekian lama sampai jendelanya tersambung (WebSocket ?jadwal=1).
// Yang menentukan "jendela sudah ada" adalah KONEKSI itu, bukan proses Edge: menutup jendela tidak selalu
// mematikan proses Edge-nya (mode latar belakang Edge), jadi proses yang masih hidup tidak berarti ada jendela.
const TUNGGU_JENDELA_MS = Number(process.env.VIBE_JENDELA_TUNGGU_MS) || 30_000;

function bukaJendelaJadwal() {
  const sekarang = Date.now();
  if (sekarang - terakhirBukaJendela < TUNGGU_JENDELA_MS) return; // baru dibuka, beri waktu memuat
  if (terakhirBukaJendela > 0)
    console.log(
      `Belum ada jendela jadwal yang tersambung setelah ${Math.round((sekarang - terakhirBukaJendela) / 1000)} dtk; membuka lagi.`,
    );
  terakhirBukaJendela = sekarang;
  const url = `http://localhost:${PORT}/?jadwal=1`;
  if (process.platform !== "win32" && !process.env.VIBE_EDGE_PATH) {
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
    anak.on("exit", (kode) => {
      console.log(`Jendela jadwal: proses Edge selesai (kode ${kode}).`);
      if (jendelaJadwal === anak) jendelaJadwal = null;
    });
    jendelaJadwal = anak;
    console.log(
      `Jendela jadwal dibuka (pid ${anak.pid}), membawanya ke depan...`,
    );
    bawaJendelaJadwalKeDepan();
  } catch (e) {
    console.error("Gagal membuka jendela:", e.message);
  }
}

// Menutup jendela yang dibuka server (bukan jendela yang dibuka pengguna sendiri).
function tutupJendelaJadwal(tundaMs = 8000) {
  const anak = jendelaJadwal;
  if (!anak || !anak.pid) return;
  setTimeout(async () => {
    if (jendelaJadwal !== anak) return;
    // Batal bila ada pekerjaan lain, di proyek mana pun, yang menunggu giliran atau sedang berjalan.
    const r = await ringkasanGlobal().catch(() => ({
      antreAtauBerjalan: true,
    }));
    if (r.antreAtauBerjalan || jendelaJadwal !== anak) return;
    jendelaJadwal = null;
    spawn("taskkill", ["/PID", String(anak.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    })
      .on("error", () => anak.kill())
      .unref();
  }, tundaMs);
}

// Sesi pekerjaan terjadwal tidak boleh muncul di /resume dan tidak menjadi "sesi terakhir".
// Sesi lama yang sudah terlanjur tercatat dikenali dari ID pekerjaan atau judul "Jadwal: ...".
const sesiTerjadwalDari = (jobs, s) =>
  /^Jadwal: /.test(s?.judul ?? "") ||
  jobs.some((j) => j.sessionId && j.sessionId === s?.id);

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

// Mengembalikan true bila penjaga baru saja diaktifkan (sebelumnya mati).
async function aktifkanLatar() {
  if (!latarDidukung) return false;
  const sudahAktif = await portAktif(PORT_PENGAWAS);
  jalankanLatar("pasang"); // idempoten: memperbarui pendaftaran login dan memastikan penjaga hidup
  return !sudahAktif;
}

let idleSejak = null;
async function periksaIdle() {
  if (!latarDidukung || wss.clients.size > 0) {
    idleSejak = null;
    return;
  }
  // Semua proyek terdaftar dihitung, bukan hanya proyek yang sedang dibuka di UI.
  const r = await ringkasanGlobal();
  if (r.antreAtauBerjalan || r.dekat) {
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
    if (r.menunggu) {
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

wss.on("connection", (ws, req) => {
  // Hanya jendela yang dibuka otomatis dengan ?jadwal=1 yang menerima pekerjaan terjadwal.
  let jendelaOtomatisJadwal = false;
  try {
    jendelaOtomatisJadwal =
      new URL(req.url ?? "/", "http://localhost").searchParams.get("jadwal") ===
      "1";
  } catch {
    /* alamat tidak valid: jendela biasa */
  }
  if (jendelaOtomatisJadwal) klienJendelaJadwal.add(ws);
  // Proyek SETIAP jendela terpisah: ctx.dir dibaca lewat projDir() oleh semua helper sesi/riwayat/jadwal.
  const ctx = { dir: PROJECT_DIR };
  const penjadwal = new Penjadwal({
    dir: ctx.dir,
    onBerubah: () =>
      kirim({
        type: "jadwal_daftar",
        jobs: penjadwal.daftar().map(ringkasJadwal),
      }),
  });
  semuaPenjadwal.add(penjadwal);
  const sesiTerjadwal = (s) => sesiTerjadwalDari(penjadwal.daftar(), s);
  let sessionId = null;
  let judulSesi = "";
  let riwayat = [];
  let sedangJalan = null; // AbortController untuk permintaan yang sedang berjalan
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
    sibukWs.delete(ws);
    klienJendelaJadwal.delete(ws);
    semuaPenjadwal.delete(penjadwal);
  });

  // Muat sesi terakhir dulu, baru kirim init agar client langsung dapat riwayat
  const siap = konteksProyek.run(ctx, async () => {
    // Jendela menyebut proyeknya lewat ?proyek=... (dipakai `vibe-app` dan saat sambung ulang otomatis).
    let diminta = null;
    try {
      diminta = new URL(req.url ?? "/", "http://localhost").searchParams.get(
        "proyek",
      );
    } catch {
      /* alamat tidak valid: pakai proyek bawaan */
    }
    if (diminta) {
      const abs = await gantiProject(diminta);
      if (abs) ctx.dir = abs;
    }
    await penjadwal.gantiProyek(ctx.dir);
    await muatSesiTerakhir();
    const daftar = await bacaDaftarModel();
    kirim({
      type: "init",
      project: ctx.dir,
      ...ringkasModel(daftar),
      aplikasiSendiri: ctx.dir === APP_DIR,
      izinkanSemua: izinkanSemuaTersimpan,
    });
    kirim({
      type: "jadwal_daftar",
      jobs: penjadwal.daftar().map(ringkasJadwal),
    });
    jadwalkanSinkron(); // tawarkan pekerjaan antre (proyek mana pun) ke jendela yang baru tersambung
  });

  // Menjalankan satu permintaan ke asisten. `jadwal` diisi bila berasal dari pekerjaan terjadwal,
  // dan `acAwal` adalah AbortController yang sudah dipasang saat pekerjaan diambil.
  async function jalankanPertanyaan(data, jadwal = null, acAwal = null) {
    const { prompt = "", model, lampiran, effort } = data;
    const effortLevel = ["low", "medium", "high", "xhigh"].includes(effort)
      ? effort
      : EFFORT;
    const adaLampiran = Array.isArray(lampiran) && lampiran.length > 0;
    if (typeof prompt !== "string" || (!prompt.trim() && !adaLampiran)) return;
    if (sedangJalan && sedangJalan !== acAwal) return;

    const ac = acAwal ?? new AbortController();
    sedangJalan = ac;
    sibukWs.add(ws);
    let hasil = { status: "selesai", catatan: "" };
    const mulaiRespons = Date.now();
    const teks = prompt.trim() || "Tolong lihat lampiran ini.";
    const sesiBaru = !sessionId && !jadwal;
    const judulCadangan = teks.replace(/\s+/g, " ").slice(0, 60);
    if (sesiBaru) judulSesi = judulCadangan;
    const idSesiJudul = { id: null };
    let judulSaranAI = "";
    let sesiSudahDicatat = false;
    let updateJudulBerjalan = false;
    let tugasJudul = null;

    const terapkanJudulAI = async () => {
      if (
        !sesiBaru ||
        !sesiSudahDicatat ||
        updateJudulBerjalan ||
        !idSesiJudul.id ||
        !judulSaranAI
      )
        return;
      updateJudulBerjalan = true;
      try {
        const judulBaru = judulSaranAI;
        judulSaranAI = "";
        const diperbarui = await perbaruiJudulSesi(
          idSesiJudul.id,
          judulCadangan,
          judulBaru,
        );
        if (diperbarui && sessionId === idSesiJudul.id) {
          judulSesi = judulBaru;
          kirim({ type: "session_title", judul: judulBaru });
        }
      } catch (e) {
        console.warn("Gagal menyimpan judul sesi AI:", e.message);
      } finally {
        updateJudulBerjalan = false;
      }
    };

    try {
      if (sesiBaru && teks.length > 60) {
        // Buat judul di latar belakang hanya untuk pesan panjang agar tidak
        // menambah biaya untuk judul yang sudah cukup jelas dari pesan pendek.
        tugasJudul = buatJudulSesiDenganAI({
          prompt: teks,
          lampiran,
          model: model || MODEL_DEFAULT,
          dir: projDir(),
        })
          .then(async (judul) => {
            judulSaranAI = judul;
            await terapkanJudulAI();
          })
          .catch((e) => console.warn("Gagal membuat judul sesi AI:", e.message));
      }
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
          cwd: projDir(),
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
        if (msg.session_id) {
          sessionId = msg.session_id;
          if (sesiBaru) idSesiJudul.id = msg.session_id;
        }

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
      sibukWs.delete(ws);
      for (const x of riwayat) {
        if (x.k === "alat" && !x.selesai) {
          x.selesai = true;
          x.galat = true;
        }
      }
      if (sessionId) {
        try {
          if (!jadwal) {
            await catatSesi(sessionId, judulSesi);
            if (sesiBaru) {
              idSesiJudul.id = sessionId;
              sesiSudahDicatat = true;
            }
          }
          const indeksJawaban = riwayat.findLastIndex(
            (item) => item.k === "ai",
          );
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
      // Jangan menahan status selesai menunggu judul; bila belum siap, callback
      // akan memperbarui sesi setelah respons utama sudah tampil.
      await terapkanJudulAI();
      kirim({ type: "done" });
      if (jadwal) {
        if (hasil.status === "selesai") {
          const jawaban =
            [...riwayat].reverse().find((x) => x.k === "ai")?.teks ?? "";
          hasil.catatan = jawaban.replace(/\s+/g, " ").trim().slice(0, 300);
        }
        // Hasil dicatat di berkas proyek PEMILIK pekerjaan (bukan proyek yang sedang dilihat di UI) dan klaim global dilepas.
        await jadwalStore
          .selesaiJob(
            jadwal.projectDir,
            jadwal.id,
            hasil.status,
            hasil.catatan,
            sessionId,
          )
          .catch((e) =>
            console.error("Gagal mencatat hasil jadwal:", e.message),
          );
        await penjadwal.segarkan().catch(() => {});
        const masihAda = (
          await ringkasanGlobal().catch(() => ({ antreAtauBerjalan: true }))
        ).antreAtauBerjalan;
        kirim({
          type: "jadwal_selesai",
          id: jadwal.id,
          judul: jadwal.judul,
          status: hasil.status,
          catatan: hasil.catatan,
          tutupJendela: !masihAda && !!jendelaJadwal,
        });
        if (!masihAda) tutupJendelaJadwal();
        jadwalkanSinkron(); // langsung ambil pekerjaan antre berikutnya (lintas proyek), tanpa menunggu tik
      }
    }
  }

  ws.on("message", (raw) =>
    konteksProyek.run(ctx, async () => {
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
        const id = String(data.id ?? "");
        // Folder proyek pekerjaan datang dari tawaran server; hanya proyek yang terdaftar yang dipercaya.
        const dir = path.resolve(
          typeof data.projectDir === "string" && data.projectDir
            ? data.projectDir
            : ctx.dir,
        );
        if (
          !(await daftarProyekJadwal()).some((p) =>
            jadwalStore.samaPath(p, dir),
          )
        )
          return;
        const ada = (await jadwalStore.bacaProyek(dir)).find(
          (item) => item.id === id,
        );
        if (!ada || ada.status !== "antre") return;
        // Klaim atomik lintas proses: hanya satu pekerjaan berjalan di seluruh proyek.
        const klaim = await jadwalStore.klaimJob(dir, id);
        if (!klaim.ok) return;
        const ac = new AbortController();
        sedangJalan = ac;
        sibukWs.add(ws);
        const denyut = setInterval(
          () => jadwalStore.denyutKlaim(dir, id).catch(() => {}),
          20_000,
        );
        const job = { ...ada, status: "berjalan", projectDir: dir };
        const gagalMulai = async (catatan) => {
          sedangJalan = null;
          sibukWs.delete(ws);
          await jadwalStore
            .selesaiJob(dir, id, "gagal", catatan)
            .catch((e) =>
              console.error("Gagal mencatat hasil jadwal:", e.message),
            );
          await penjadwal.segarkan().catch(() => {});
          const masihAda = (
            await ringkasanGlobal().catch(() => ({ antreAtauBerjalan: true }))
          ).antreAtauBerjalan;
          kirim({
            type: "jadwal_selesai",
            id,
            judul: job.judul,
            status: "gagal",
            catatan,
            tutupJendela: !masihAda && !!jendelaJadwal,
          });
          if (!masihAda) tutupJendelaJadwal();
          jadwalkanSinkron();
        };
        try {
          // Galat asli (ENOENT, EACCES, ...) ikut dicatat; tidak diratakan menjadi satu pesan menyesatkan.
          try {
            const st = await fs.stat(dir);
            if (!st.isDirectory())
              return await gagalMulai(`Jalur proyek bukan folder: ${dir}`);
          } catch (e) {
            return await gagalMulai(
              `Tidak bisa membuka folder proyek ${dir}: ${e.code ?? "galat"} ${e.message}`,
            );
          }
          sessionId = null;
          judulSesi = `Jadwal: ${job.judul}`.slice(0, 60);
          riwayat = [];
          kirim({
            type: "command_result",
            command: "project_change",
            data: {
              success: true,
              path: dir,
              aplikasiSendiri: dir === APP_DIR,
              jadwal: true,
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
          // PROJECT_DIR (proyek sesi biasa) tidak disentuh: pekerjaan ini hidup di konteks proyeknya sendiri.
          await konteksProyek.run({ dir }, () =>
            jalankanPertanyaan(
              {
                prompt: job.deskripsi,
                model: job.model || data.model,
                effort: job.effort || data.effort,
              },
              job,
              ac,
            ),
          );
          // Bila jalankanPertanyaan keluar lebih awal tanpa menyentuh blok akhirnya, pekerjaan tidak boleh menggantung.
          if (sedangJalan === ac)
            await gagalMulai(
              "Pekerjaan tidak dijalankan: permintaan ke asisten tidak dimulai.",
            );
        } catch (e) {
          console.error(`Pekerjaan terjadwal ${id} gagal dimulai:`, e);
          if (sedangJalan === ac)
            await gagalMulai(
              `Gagal memulai pekerjaan: ${e?.message ?? e}${petunjukEnv()}`,
            );
        } finally {
          clearInterval(denyut);
        }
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
              {
                name: "Grep",
                description: "Mencari teks di dalam file proyek.",
              },
              {
                name: "Edit",
                description: "Mengubah bagian tertentu pada file.",
              },
              {
                name: "Write",
                description: "Membuat atau menulis ulang file.",
              },
              { name: "Bash", description: "Menjalankan perintah terminal." },
              { name: "WebSearch", description: "Mencari informasi di web." },
              { name: "WebFetch", description: "Membaca halaman web." },
            ],
            note: "Mode Izinkan Semua menyetujui permintaan izin tool otomatis. Tool yang diaktifkan tetap mengikuti konfigurasi server.",
          });
        } else if (command === "project_current") {
          balas({ path: ctx.dir });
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
          // Sesi jadwal bisa berasal dari proyek lain: kembalikan tampilan ke proyek sesi biasa.
          kirim({
            type: "command_result",
            command: "project_change",
            data: {
              success: true,
              path: ctx.dir,
              aplikasiSendiri: ctx.dir === APP_DIR,
            },
          });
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
            const hasil = await penjadwal.simpan(arg);
            if (hasil.ok) await jadwalStore.daftarkan(ctx.dir);
            if (hasil.ok)
              hasil.peringatan = await peringatanBentrok(
                penjadwal.ambil(hasil.id),
              ).catch(() => null);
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
          const abs = await gantiProject(arg);
          if (abs) {
            ctx.dir = abs; // hanya jendela ini yang berpindah
            PROJECT_DIR = abs; // proyek bawaan untuk jendela baru tanpa ?proyek=
            await penjadwal.gantiProyek(abs);
          }
          balas({
            success: !!abs,
            path: ctx.dir,
            aplikasiSendiri: ctx.dir === APP_DIR,
          });
          if (abs)
            await muatSesiTerakhir(`Folder proyek diganti ke: ${ctx.dir}`);
        }
        return;
      }

      await konteksProyek.run({ dir: ctx.dir }, () => jalankanPertanyaan(data)); // salinan: pindah proyek tidak mengubah permintaan yang berjalan
    }),
  );
});

server.listen(PORT, HOST, () => {
  console.log(`Buka http://localhost:${PORT}`);
  console.log("Folder kerja asisten:", PROJECT_DIR);
  jadwalkanSinkron();
  setInterval(jadwalkanSinkron, 3000).unref();
});
