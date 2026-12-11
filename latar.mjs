// Penjaga jadwal Vibe-App (Windows).
//
//   node latar.mjs pasang     daftarkan agar menyala otomatis saat login Windows, lalu nyalakan penjaga sekarang
//   node latar.mjs lepas      batalkan menyala otomatis saat login
//   node latar.mjs buka       buka tampilan Vibe-App (menyalakan server/9Router bila belum aktif)
//   node latar.mjs tidur      matikan server dan 9Router, penjaga tetap hidup
//   node latar.mjs matikan    lepas + hentikan semuanya (dipanggil server saat tidak ada pekerjaan lagi)
//   node latar.mjs berhenti   hentikan penjaga, server, dan 9Router yang dinyalakan olehnya
//   node latar.mjs status     tampilkan kondisi saat ini
//   node latar.mjs jalan      penjaga itu sendiri (dipanggil otomatis saat login; tanpa jendela)
//
// Cara kerja: selama masih ada pekerjaan terjadwal, hanya PENJAGA kecil ini yang hidup. Ia membaca
// ~/.vibe-app/jadwal.json dan, sekitar 1 menit sebelum sebuah pekerjaan, menyalakan 9Router dan server.
// Server membuka jendela, mengerjakan pekerjaannya, lalu memanggil `tidur` (masih ada pekerjaan nanti)
// atau `matikan` (sudah tidak ada pekerjaan).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { waktuJalan } from "./scheduler.mjs";

const SKRIP = fileURLToPath(import.meta.url);
const APP_DIR = path.dirname(SKRIP);
const FOLDER = path.join(os.homedir(), ".vibe-app");
const LOG = path.join(FOLDER, "latar.log");
const FILE_JADWAL_LEGACY = path.join(FOLDER, "jadwal.json");
const FILE_REGISTRY_JADWAL = path.join(FOLDER, "proyek-jadwal.json");
const PORT_SERVER = 3000;
const PORT_ROUTER = Number(process.env.VIBE_PORT_ROUTER) || 20128;
const PORT_KUNCI = 39731; // hanya satu penjaga boleh memegang port ini
const SIAGA_MS = Number(process.env.VIBE_SIAGA_MS) || 60_000; // dinyalakan sekian lama sebelum jadwal
const BATAS_ANTRE_MS = 24 * 60 * 60 * 1000; // antrean tetap hidup untuk job berikutnya setelah job lama
const TOLERANSI_LEWAT_MS = 2 * 60 * 1000;
const SEPI_MS = Number(process.env.VIBE_SEPI_MS) || 120_000; // tanpa pekerjaan selama ini = penjaga berhenti
const TIK_MS = Number(process.env.VIBE_TIK_LATAR_MS) || 10_000;
const NAMA_RUN = "VibeAppLatar";
const KUNCI_RUN = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const WINDOWS = process.platform === "win32";
const AKTIF = ["menunggu", "antre", "berjalan"];

fs.mkdirSync(FOLDER, { recursive: true });

function catat(pesan) {
  const baris = `${new Date().toISOString()} ${pesan}`;
  console.log(baris);
  try {
    fs.appendFileSync(LOG, baris + "\n");
  } catch {
    /* log tidak wajib */
  }
}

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

const filePid = (nama) => path.join(FOLDER, `${nama}.pid`);

function bacaJadwal() {
  const files = [];
  try {
    const registry = JSON.parse(fs.readFileSync(FILE_REGISTRY_JADWAL, "utf-8"));
    if (Array.isArray(registry.projects))
      for (const project of registry.projects) {
        if (typeof project !== "string") continue;
        const abs = path.resolve(project);
        files.push(path.join(abs, ".vibe", "jadwal.json"));
      }
  } catch {}
  files.push(FILE_JADWAL_LEGACY);
  const jobs = [];
  const ids = new Set();
  for (const file of new Set(files)) {
    try {
      const d = JSON.parse(fs.readFileSync(file, "utf-8"));
      if (Array.isArray(d.jobs))
        for (const j of d.jobs)
          if (j && typeof j.tanggal === "string" && typeof j.waktu === "string" && typeof j.projectDir === "string" && !ids.has(`${path.resolve(j.projectDir)}:${j.id}`)) {
            ids.add(`${path.resolve(j.projectDir)}:${j.id}`);
            jobs.push(j);
          }
    } catch {}
  }
  return jobs;
}

function tandaiAntrean() {
  const now = Date.now();
  const jobs = bacaJadwal();
  for (const project of new Set(jobs.map((j) => path.resolve(j.projectDir)))) {
    const file = path.join(project, ".vibe", "jadwal.json");
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf-8"));
      if (!Array.isArray(data.jobs)) continue;
      let changed = false;
      for (const job of data.jobs) {
        if (!job || job.status !== "menunggu") continue;
        const due = waktuJalan(job);
        if (now < due) continue;
        if (now - due > TOLERANSI_LEWAT_MS) {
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
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
        fs.renameSync(tmp, file);
      }
    } catch (e) { catat(`Tidak bisa memperbarui jadwal ${project}: ${e.message}`); }
  }
}

function projectDue() {
  tandaiAntrean();
  const now = Date.now();
  return bacaJadwal()
    .filter((j) => AKTIF.includes(j.status) && (j.status === "antre" || j.status === "berjalan" || now >= waktuJalan(j) - SIAGA_MS))
    .sort((a, b) => (a.status === "antre" ? 0 : 1) - (b.status === "antre" ? 0 : 1) || waktuJalan(a) - waktuJalan(b))[0]?.projectDir;
}

// ---------- menyalakan dan mematikan proses ----------
function nyalakan(nama, perintah, args, opsi = {}) {
  if (fs.existsSync(LOG) && fs.statSync(LOG).size > 1_000_000)
    fs.truncateSync(LOG, 0);
  const fd = fs.openSync(LOG, "a");
  const anak = spawn(perintah, args, {
    cwd: APP_DIR,
    detached: true, // tetap hidup walau penjaga dimulai ulang
    stdio: ["ignore", fd, fd],
    windowsHide: true,
    ...opsi,
  });
  anak.on("error", (e) => catat(`${nama}: gagal dinyalakan (${e.message})`));
  if (anak.pid) fs.writeFileSync(filePid(nama), String(anak.pid));
  anak.unref();
}

// 9Router TIDAK dijalankan lewat perintah `9router` biasa: itu menampilkan menu interaktif dan membuka
// terminal. Opsi --tray --skip-update adalah mode latar belakang resmi (sama dengan "Hide to Tray"),
// tanpa menu dan tanpa pemeriksaan pembaruan. Node dipanggil langsung agar jendela konsol tersembunyi.
function cariCliRouter() {
  const kandidat = [
    process.env.VIBE_9ROUTER_CLI,
    process.env.APPDATA &&
      path.join(
        process.env.APPDATA,
        "npm",
        "node_modules",
        "9router",
        "cli.js",
      ),
  ].filter(Boolean);
  for (const k of kandidat) if (fs.existsSync(k)) return k;
  const r = spawnSync("npm", ["root", "-g"], {
    encoding: "utf-8",
    shell: true,
    windowsHide: true,
  });
  if (r.status === 0) {
    const p = path.join(r.stdout.trim(), "9router", "cli.js");
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function nyalakanRouter() {
  if (process.env.VIBE_9ROUTER_CMD) {
    // Penggantian manual (atau untuk uji): perintah apa pun yang membuka port 9Router.
    return nyalakan("router", process.env.VIBE_9ROUTER_CMD, [], {
      shell: true,
    });
  }
  const cli = cariCliRouter();
  if (!cli) {
    catat(
      "9Router tidak ditemukan. Atur variabel VIBE_9ROUTER_CLI ke jalur cli.js milik 9router.",
    );
    return;
  }
  nyalakan("router", process.execPath, [
    cli,
    "--tray",
    "--skip-update",
    "--no-browser",
    "-p",
    String(PORT_ROUTER),
  ]);
}

const nyalakanServer = () => {
  const projectDir = projectDue();
  if (!projectDir) return;
  nyalakan("server", process.execPath, [path.join(APP_DIR, "server.mjs")], {
    env: { ...process.env, VIBE_PROJECT_DIR: projectDir, VIBE_JADWAL_LATAR: "1" },
  });
};

function matikan(pid) {
  if (WINDOWS)
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  else
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* sudah mati */
    }
}

function pidPadaPort(port) {
  if (!WINDOWS) return null;
  const r = spawnSync("netstat", ["-ano", "-p", "TCP"], {
    encoding: "utf-8",
    windowsHide: true,
  });
  for (const baris of (r.stdout ?? "").split("\n")) {
    if (baris.includes("LISTENING") && baris.includes(`:${port} `))
      return Number(baris.trim().split(/\s+/).pop()) || null;
  }
  return null;
}

// Hanya menghentikan yang dinyalakan olehnya (ada berkas PID). Server/9Router yang Anda nyalakan sendiri tidak disentuh.
// Penjaga dihentikan lebih dulu dan server paling akhir, karena perintah ini bisa dipanggil oleh server itu sendiri.
function hentikan(nama = ["latar", "router", "server"]) {
  const daftar = [];
  for (const n of nama) {
    try {
      const pid = Number(fs.readFileSync(filePid(n), "utf-8"));
      fs.unlinkSync(filePid(n));
      if (pid) daftar.push([n, pid]);
    } catch {
      /* tidak ada */
    }
  }
  for (const [n, pid] of daftar) {
    matikan(pid);
    if (n === "router") {
      // Server 9Router dijalankan sebagai proses anak yang terpisah; pastikan port-nya benar-benar bebas.
      const pemilik = pidPadaPort(PORT_ROUTER);
      if (pemilik) matikan(pemilik);
    }
    console.log(`${n}: dihentikan (pid ${pid}).`);
  }
}

// ---------- jalan: penjaga ----------
function jalan() {
  const kunci = net.createServer();
  kunci.once("error", (e) => {
    if (e.code === "EADDRINUSE") {
      console.log("Penjaga Vibe-App sudah berjalan.");
      process.exit(0);
    }
    throw e;
  });
  kunci.listen(PORT_KUNCI, "127.0.0.1", () => {
    fs.writeFileSync(filePid("latar"), String(process.pid));
    catat(`Penjaga dimulai (pid ${process.pid}).`);
    if (
      !process.env.ANTHROPIC_BASE_URL ||
      !(process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY)
    )
      catat(
        "PERINGATAN: ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN belum diatur sebagai variabel pengguna (gunakan setx).",
      );
    const terakhir = { router: 0, server: 0 };
    let sepiSejak = null;

    const pastikan = async (nama, port, mulai) => {
      if (await portAktif(port)) return;
      if (Date.now() - terakhir[nama] < (nama === "router" ? 20_000 : 8_000))
        return; // beri waktu untuk menyala
      terakhir[nama] = Date.now();
      catat(`${nama} dinyalakan untuk pekerjaan terjadwal.`);
      mulai();
    };

    const periksa = async () => {
      const sekarang = Date.now();
      tandaiAntrean();
      const aktif = bacaJadwal().filter((j) => AKTIF.includes(j.status));
      const perlu = aktif.some(
        (j) =>
          j.status === "berjalan" ||
          (j.status === "antre" && sekarang - (j.antreSejak ?? sekarang) <= BATAS_ANTRE_MS) ||
          (j.status === "menunggu" && sekarang >= waktuJalan(j) - SIAGA_MS),
      );
      if (perlu) {
        sepiSejak = null;
        await pastikan("router", PORT_ROUTER, nyalakanRouter);
        await pastikan("server", PORT_SERVER, nyalakanServer);
      } else if (aktif.length > 0) {
        sepiSejak = null; // ada pekerjaan nanti: tetap siaga
      } else if (await portAktif(PORT_SERVER)) {
        sepiSejak = null; // tidak ada pekerjaan, tetapi server masih dipakai: biarkan server yang memutuskan
      } else {
        sepiSejak ??= sekarang;
        if (sekarang - sepiSejak >= SEPI_MS) {
          catat(
            "Tidak ada pekerjaan terjadwal lagi: penjaga berhenti dan penyalaan otomatis dicabut.",
          );
          lepas();
          hentikan(["router", "server"]);
          try {
            fs.unlinkSync(filePid("latar"));
          } catch {
            /* sudah tidak ada */
          }
          process.exit(0);
        }
      }
    };
    periksa();
    setInterval(periksa, TIK_MS);
  });
}

// ---------- buka: tampilkan jendela ----------
function cariEdge() {
  const dasar = [
    process.env["PROGRAMFILES(X86)"],
    process.env.PROGRAMFILES,
    process.env.LOCALAPPDATA,
  ].filter(Boolean);
  for (const d of dasar) {
    const p = path.join(d, "Microsoft", "Edge", "Application", "msedge.exe");
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function buka() {
  if (!(await portAktif(PORT_KUNCI)))
    spawn(process.execPath, [SKRIP, "jalan"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
  if (!(await portAktif(PORT_ROUTER))) nyalakanRouter();
  if (!(await portAktif(PORT_SERVER))) {
    console.log("Server belum berjalan, menyalakan...");
    nyalakanServer();
    for (let i = 0; i < 60 && !(await portAktif(PORT_SERVER)); i++)
      await new Promise((r) => setTimeout(r, 500));
    if (!(await portAktif(PORT_SERVER))) {
      console.error(`Server tidak kunjung aktif. Lihat log: ${LOG}`);
      process.exit(1);
    }
  }
  const url = `http://localhost:${PORT_SERVER}`;
  if (!WINDOWS) return console.log(`Server aktif. Buka ${url} di browser.`);
  const edge = cariEdge();
  const anak = edge
    ? spawn(edge, [`--app=${url}`], { detached: true, stdio: "ignore" })
    : spawn("cmd.exe", ["/c", "start", "", url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
  anak.on("error", (e) => console.error("Gagal membuka jendela:", e.message));
  anak.unref();
  console.log(`Vibe-App dibuka (${url}). Server tidak dimulai ulang.`);
}

// ---------- pasang / lepas ----------
const FILE_ENV = path.join(FOLDER, "env.json");
const KUNCI_ENV = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
];

// Proses latar belakang tidak mewarisi variabel dari terminal Anda, jadi variabel penyambung ke 9Router
// disimpan ke berkas di folder pengguna (hanya diisi bila terminal ini memilikinya; tidak pernah dihapus).
function simpanEnv() {
  let ada = {};
  try {
    ada = JSON.parse(fs.readFileSync(FILE_ENV, "utf-8"));
  } catch {
    /* belum ada */
  }
  const baru = { ...ada };
  for (const k of KUNCI_ENV) if (process.env[k]) baru[k] = process.env[k];
  const tersimpan = KUNCI_ENV.filter((k) => baru[k]);
  if (JSON.stringify(baru) !== JSON.stringify(ada)) {
    fs.writeFileSync(FILE_ENV, JSON.stringify(baru, null, 2), { mode: 0o600 });
    console.log(
      `Variabel disimpan ke ${FILE_ENV} (${KUNCI_ENV.filter((k) => process.env[k]).join(", ")}).`,
    );
  }
  if (!baru.ANTHROPIC_BASE_URL)
    console.warn(
      "PERINGATAN: ANTHROPIC_BASE_URL belum diatur di terminal ini dan belum tersimpan. Pekerjaan terjadwal akan gagal\n" +
        "dengan galat model. Atur variabelnya (lihat README), lalu jalankan `node latar.mjs pasang` lagi.",
    );
  return tersimpan;
}

function pasang() {
  simpanEnv();
  if (!WINDOWS) {
    console.log(
      "Menyala otomatis saat login hanya tersedia di Windows. Menyalakan penjaga sekarang saja.",
    );
  } else {
    const vbs = path.join(FOLDER, "latar.vbs");
    fs.writeFileSync(
      vbs,
      [
        'Set sh = CreateObject("WScript.Shell")',
        `sh.CurrentDirectory = "${APP_DIR}"`,
        `sh.Run """${process.execPath}"" ""${SKRIP}"" jalan", 0, False`,
        "",
      ].join("\r\n"),
    );
    const r = spawnSync(
      "reg",
      [
        "add",
        KUNCI_RUN,
        "/v",
        NAMA_RUN,
        "/t",
        "REG_SZ",
        "/d",
        `wscript.exe "${vbs}"`,
        "/f",
      ],
      { encoding: "utf-8" },
    );
    if (r.status !== 0) {
      console.error(
        "Gagal mendaftarkan menyala otomatis:",
        (r.stderr || r.stdout || "").trim(),
      );
      process.exit(1);
    }
    console.log(
      "Terdaftar: penjaga jadwal akan menyala setiap kali Anda login Windows.",
    );
  }
  spawn(process.execPath, [SKRIP, "jalan"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  }).unref();
  console.log(
    "Penjaga dinyalakan. Cek kondisinya dengan: node latar.mjs status",
  );
}

function lepas() {
  if (!WINDOWS)
    return console.log("Tidak ada yang perlu dilepas di sistem ini.");
  const r = spawnSync("reg", ["delete", KUNCI_RUN, "/v", NAMA_RUN, "/f"], {
    encoding: "utf-8",
  });
  console.log(
    r.status === 0
      ? "Dilepas: tidak akan menyala otomatis saat login lagi."
      : "Belum terdaftar.",
  );
}

async function status() {
  const [router, server, penjaga] = await Promise.all([
    portAktif(PORT_ROUTER),
    portAktif(PORT_SERVER),
    portAktif(PORT_KUNCI),
  ]);
  const daftar = WINDOWS
    ? spawnSync("reg", ["query", KUNCI_RUN, "/v", NAMA_RUN], {
        encoding: "utf-8",
      }).status === 0
    : false;
  const menunggu = bacaJadwal().filter((j) => AKTIF.includes(j.status)).length;
  console.log(`Penjaga jadwal  : ${penjaga ? "berjalan" : "mati"}`);
  console.log(
    `Server Vibe-App : ${server ? "aktif" : "mati"} (port ${PORT_SERVER})`,
  );
  console.log(
    `9Router         : ${router ? "aktif" : "mati"} (port ${PORT_ROUTER})`,
  );
  console.log(`Pekerjaan mendatang: ${menunggu}`);
  console.log(`Menyala otomatis saat login: ${daftar ? "ya" : "tidak"}`);
  console.log(`Log             : ${LOG}`);
}

const perintah = process.argv[2];
if (perintah === "jalan") jalan();
else if (perintah === "buka") await buka();
else if (perintah === "pasang") pasang();
else if (perintah === "lepas") lepas();
else if (perintah === "tidur") hentikan(["router", "server"]);
else if (perintah === "berhenti") hentikan();
else if (perintah === "matikan") {
  lepas();
  hentikan();
} else if (perintah === "status") await status();
else
  console.log(
    "Pemakaian: node latar.mjs buka | pasang | lepas | tidur | matikan | berhenti | status | jalan",
  );
