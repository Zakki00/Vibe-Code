// Tes integrasi penyimpanan jadwal lintas proyek memakai folder sementara (tidak menyentuh data pengguna).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as S from "./jadwal-store.mjs";

const STORE = fileURLToPath(new URL("./jadwal-store.mjs", import.meta.url));
const MENIT = 60_000;

async function lingkungan(t, nama = ["a", "b", "c"]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "vibe-integrasi-"));
  const lama = process.env.VIBE_APP_HOME;
  process.env.VIBE_APP_HOME = path.join(root, "home");
  t.after(async () => {
    if (lama === undefined) delete process.env.VIBE_APP_HOME;
    else process.env.VIBE_APP_HOME = lama;
    await fs.rm(root, { recursive: true, force: true });
  });
  const dirs = {};
  for (const n of nama) {
    dirs[n] = path.join(root, `proyek-${n}`);
    await fs.mkdir(dirs[n], { recursive: true });
    await S.daftarkan(dirs[n]);
  }
  return { root, dirs, semua: Object.values(dirs) };
}

const pad = (n) => String(n).padStart(2, "0");
const tgl = (ms) => { const d = new Date(ms); return { tanggal: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, waktu: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; };
// Menaruh pekerjaan langsung di berkas proyek, waktunya `saat` (dibulatkan ke menit).
async function taruh(dir, id, saat, status = "menunggu", ekstra = {}) {
  const menit = Math.floor(saat / MENIT) * MENIT;
  await S.ubahProyek(dir, (jobs) => {
    jobs.push({ id, judul: id, deskripsi: `kerjakan ${id}`, ...tgl(menit), projectDir: dir, status, dibuat: 1, ...ekstra });
    return { simpan: true };
  });
  return menit;
}

test("daftar A/B terisolasi dan projectDir dinormalisasi ke folder pemilik berkas", async (t) => {
  const { dirs } = await lingkungan(t, ["a", "b"]);
  await taruh(dirs.a, "ja", Date.now() + 10 * MENIT);
  await taruh(dirs.b, "jb", Date.now() + 10 * MENIT);
  assert.deepEqual((await S.bacaProyek(dirs.a)).map((j) => j.id), ["ja"]);
  assert.deepEqual((await S.bacaProyek(dirs.b)).map((j) => j.id), ["jb"]);
  // projectDir salah/berbeda huruf di dalam berkas tidak membuat pekerjaan hilang atau tertukar
  const file = S.fileJadwal(dirs.a);
  const d = JSON.parse(await fs.readFile(file, "utf-8"));
  d.jobs[0].projectDir = dirs.a.toUpperCase() + path.sep + ".." + path.sep + path.basename(dirs.a).toUpperCase();
  await fs.writeFile(file, JSON.stringify(d));
  assert.equal((await S.bacaProyek(dirs.a))[0].projectDir, path.resolve(dirs.a));
});

test("dua pekerjaan jatuh tempo bersamaan di proyek berbeda: keduanya antre, tidak ada yang terlewat", async (t) => {
  const { dirs, semua } = await lingkungan(t, ["a", "b"]);
  const saat = await taruh(dirs.a, "ja", Date.now() - 30_000);
  await taruh(dirs.b, "jb", saat);
  const now = saat + 20_000;
  assert.equal(await S.antrekanJatuhTempo(semua, now), 2);
  const semuaJob = await S.bacaSemua(semua);
  assert.deepEqual(semuaJob.map((j) => j.status).sort(), ["antre", "antre"]);
  assert.equal(await S.antrekanJatuhTempo(semua, now), 0); // idempoten
});

test("antrean global: A berjalan, B tetap antre lalu berjalan setelah A selesai, lintas proyek", async (t) => {
  const { dirs, semua } = await lingkungan(t, ["a", "b"]);
  const saat = await taruh(dirs.a, "ja", Date.now());
  await taruh(dirs.b, "jb", saat);
  await S.antrekanJatuhTempo(semua, saat + 1000);

  assert.equal((await S.klaimJob(dirs.a, "ja")).ok, true);
  const b1 = await S.klaimJob(dirs.b, "jb");
  assert.equal(b1.ok, false);
  assert.equal(b1.alasan, "sibuk");
  assert.equal((await S.bacaProyek(dirs.b))[0].status, "antre"); // tidak gagal, hanya menunggu giliran
  assert.equal((await S.bacaProyek(dirs.a))[0].status, "berjalan");

  // B tidak boleh dianggap terputus selama klaim A hidup, dan A pun tidak
  assert.equal(await S.pulihkanTerputus(semua), 0);

  await S.selesaiJob(dirs.a, "ja", "selesai", "ok", "sesi-1");
  const a = (await S.bacaProyek(dirs.a))[0];
  assert.equal(a.status, "selesai");
  assert.equal(a.sessionId, "sesi-1");
  assert.equal((await S.klaimJob(dirs.b, "jb")).ok, true);
  await S.selesaiJob(dirs.b, "jb", "gagal", "galat asli: ECONNREFUSED");
  const b = (await S.bacaProyek(dirs.b))[0];
  assert.equal(b.status, "gagal");
  assert.equal(b.catatan, "galat asli: ECONNREFUSED"); // pesan asli tidak diratakan
  assert.equal(await S.bacaKlaimAktif(), null);
});

test("klaim bersamaan: dari banyak panggilan paralel tepat satu yang menang", async (t) => {
  const { dirs, semua } = await lingkungan(t, ["a", "b", "c"]);
  const saat = await taruh(dirs.a, "j1", Date.now());
  await taruh(dirs.b, "j2", saat);
  await taruh(dirs.c, "j3", saat);
  await S.antrekanJatuhTempo(semua, saat + 1000);
  const hasil = await Promise.all([
    S.klaimJob(dirs.a, "j1"), S.klaimJob(dirs.b, "j2"), S.klaimJob(dirs.c, "j3"),
    S.klaimJob(dirs.a, "j1"), S.klaimJob(dirs.b, "j2"), S.klaimJob(dirs.c, "j3"),
  ]);
  assert.equal(hasil.filter((h) => h.ok).length >= 1, true);
  const berjalan = (await S.bacaSemua(semua)).filter((j) => j.status === "berjalan");
  assert.equal(berjalan.length, 1); // satu pekerjaan berjalan global
});

test("kebijakan terlewat: menunggu lewat >2 menit terlewat; antre karena giliran tidak terlewat sampai 24 jam", async (t) => {
  const { dirs, semua } = await lingkungan(t, ["a", "b"]);
  const saat = await taruh(dirs.a, "lama", Date.now());
  await taruh(dirs.b, "antrean", saat);
  // Terdeteksi 10 menit kemudian (komputer mati): terlewat.
  await S.antrekanJatuhTempo([dirs.a], saat + 10 * MENIT);
  assert.equal((await S.bacaProyek(dirs.a))[0].status, "terlewat");
  // Terdeteksi tepat waktu, lalu menunggu giliran 1 jam: tetap antre.
  await S.antrekanJatuhTempo([dirs.b], saat + 5000);
  await S.antrekanJatuhTempo([dirs.b], saat + 60 * MENIT);
  assert.equal((await S.bacaProyek(dirs.b))[0].status, "antre");
  // Setelah >24 jam: kedaluwarsa.
  await S.antrekanJatuhTempo([dirs.b], saat + 25 * 60 * MENIT);
  assert.equal((await S.bacaProyek(dirs.b))[0].status, "terlewat");
  assert.equal(semua.length, 2);
});

test("klaim mati (proses sudah tidak ada): pekerjaan berjalan ditandai terputus; klaim hidup tidak disentuh", async (t) => {
  const { dirs, semua } = await lingkungan(t, ["a", "b"]);
  const saat = await taruh(dirs.a, "ja", Date.now());
  await S.antrekanJatuhTempo(semua, saat + 1000);
  assert.equal((await S.klaimJob(dirs.a, "ja")).ok, true);
  // Ganti klaim menjadi milik proses yang sudah mati.
  const anak = spawn(process.execPath, ["-e", ""]);
  await new Promise((r) => anak.on("exit", r));
  const fileKlaim = path.join(S.folderApp(), "jadwal-berjalan.json");
  const k = JSON.parse(await fs.readFile(fileKlaim, "utf-8"));
  await fs.writeFile(fileKlaim, JSON.stringify({ ...k, pid: anak.pid }));
  assert.equal(await S.pulihkanTerputus(semua), 1);
  const a = (await S.bacaProyek(dirs.a))[0];
  assert.equal(a.status, "gagal");
  assert.match(a.catatan, /Terputus/);
  // Pekerjaan berikutnya bisa diklaim (klaim mati dibersihkan).
  await taruh(dirs.b, "jb", saat);
  await S.antrekanJatuhTempo([dirs.b], saat + 1000);
  assert.equal((await S.klaimJob(dirs.b, "jb")).ok, true);
});

test("klaim tanpa denyut terlalu lama dianggap mati walau PID masih ada", async (t) => {
  const { dirs, semua } = await lingkungan(t, ["a"]);
  const saat = await taruh(dirs.a, "ja", Date.now());
  await S.antrekanJatuhTempo(semua, saat + 1000);
  const lalu = Date.now() - 10 * MENIT;
  assert.equal((await S.klaimJob(dirs.a, "ja", lalu)).ok, true);
  assert.equal(await S.bacaKlaimAktif(), null);
  assert.equal(await S.pulihkanTerputus(semua), 1);
});

test("folder di registry yang sudah dihapus/dipindah tidak menghalangi proyek lain", async (t) => {
  const { dirs, semua } = await lingkungan(t, ["a", "b"]);
  await S.daftarkan(path.join(path.dirname(dirs.a), "folder-hilang"));
  await fs.mkdir(path.join(dirs.b, ".vibe"), { recursive: true });
  await fs.writeFile(S.fileJadwal(dirs.b), "{{ rusak"); // berkas proyek B rusak
  const saat = await taruh(dirs.a, "ja", Date.now());
  const dirsRegistry = await S.bacaRegistry();
  assert.equal(dirsRegistry.length, 3);
  assert.equal(await S.antrekanJatuhTempo(dirsRegistry, saat + 1000), 1);
  assert.equal((await S.bacaSemua(dirsRegistry)).length, 1);
  assert.equal(semua.length, 2);
});

test("berkas jadwal rusak dicadangkan, tidak membuat proses lain gagal", async (t) => {
  const { dirs } = await lingkungan(t, ["a"]);
  await fs.mkdir(path.join(dirs.a, ".vibe"), { recursive: true });
  await fs.writeFile(S.fileJadwal(dirs.a), "{ bukan json");
  assert.deepEqual(await S.bacaProyek(dirs.a), []);
  await taruh(dirs.a, "ja", Date.now() + 5 * MENIT);
  const isi = await fs.readdir(path.join(dirs.a, ".vibe"));
  assert.ok(isi.some((n) => n.includes(".rusak-")));
  assert.equal((await S.bacaProyek(dirs.a)).length, 1);
});

test("penulisan bersamaan dari satu proses tidak ada yang hilang", async (t) => {
  const { dirs } = await lingkungan(t, ["a"]);
  await Promise.all(Array.from({ length: 30 }, (_, i) =>
    S.ubahProyek(dirs.a, (jobs) => { jobs.push({ id: `j${i}`, judul: "x", deskripsi: "y", tanggal: "2031-01-01", waktu: "10:00", status: "menunggu" }); return { simpan: true }; })));
  assert.equal((await S.bacaProyek(dirs.a)).length, 30);
});

test("penulisan bersamaan dari banyak PROSES (server + penjaga) tidak ada yang hilang", async (t) => {
  const { dirs } = await lingkungan(t, ["a"]);
  const storeUrl = new URL(`file:///${STORE.replaceAll("\\\\", "/").replace(/^\//, "")}`).href;
  const kode = `
    import * as S from ${JSON.stringify(storeUrl)};
    const [dir, awalan] = process.argv.slice(1);
    for (let i = 0; i < 12; i++)
      await S.ubahProyek(dir, (jobs) => { jobs.push({ id: awalan + i, judul: "x", deskripsi: "y", tanggal: "2031-01-01", waktu: "10:00", status: "menunggu" }); return { simpan: true }; });
  `;
  const anak = ["p", "q", "r", "s"].map((aw) => new Promise((res, rej) => {
    const c = spawn(process.execPath, ["--input-type=module", "-e", kode, dirs.a, aw], { env: process.env, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    c.stderr.on("data", (d) => (err += d));
    c.on("exit", (kode) => (kode === 0 ? res() : rej(new Error(err))));
  }));
  await Promise.all(anak);
  assert.equal((await S.bacaProyek(dirs.a)).length, 48);
});

test("kunci basi dari proses yang mati diambil alih", async (t) => {
  const { dirs } = await lingkungan(t, ["a"]);
  const kunci = S.fileJadwal(dirs.a) + ".lock";
  await fs.mkdir(kunci, { recursive: true });
  const lama = new Date(Date.now() - 60_000);
  await fs.utimes(kunci, lama, lama);
  await taruh(dirs.a, "ja", Date.now() + 5 * MENIT);
  assert.equal((await S.bacaProyek(dirs.a)).length, 1);
});

test("migrasi dari jadwal global lama: idempoten, dedup per proyek+ID, cadangan dibuat, sumber tidak dihapus", async (t) => {
  const { dirs } = await lingkungan(t, ["a", "b"]);
  const legacy = path.join(S.folderApp(), "jadwal.json");
  const job = (id, dir) => ({ id, judul: id, deskripsi: "d", tanggal: "2031-01-01", waktu: "10:00", projectDir: dir, status: "menunggu", dibuat: 1 });
  const awal = { jobs: [job("x1", dirs.a), job("x2", dirs.a), job("x1", dirs.b), job("hilang", path.join(dirs.a, "tidak-ada"))] };
  await fs.mkdir(S.folderApp(), { recursive: true });
  await fs.writeFile(legacy, JSON.stringify(awal));

  assert.equal(await S.migrasiLegacy(), 3);
  assert.deepEqual((await S.bacaProyek(dirs.a)).map((j) => j.id).sort(), ["x1", "x2"]);
  assert.deepEqual((await S.bacaProyek(dirs.b)).map((j) => j.id), ["x1"]); // ID sama di proyek lain tidak dianggap duplikat

  // Pengguna menghapus x2, lalu migrasi dijalankan lagi: tidak boleh hidup kembali / menggandakan.
  await S.ubahProyek(dirs.a, (jobs) => { jobs.splice(jobs.findIndex((j) => j.id === "x2"), 1); return { simpan: true }; });
  assert.equal(await S.migrasiLegacy(), 0);
  assert.equal(await S.migrasiLegacy(dirs.a), 0);
  assert.deepEqual((await S.bacaProyek(dirs.a)).map((j) => j.id), ["x1"]);

  assert.deepEqual(JSON.parse(await fs.readFile(legacy, "utf-8")), awal); // sumber utuh
  assert.deepEqual(JSON.parse(await fs.readFile(legacy + ".bak", "utf-8")), awal); // cadangan ada
});

test("registry ditulis atomik, tanpa duplikat, dan peka path tanpa membedakan huruf di Windows", async (t) => {
  const { dirs } = await lingkungan(t, ["a"]);
  assert.equal(await S.daftarkan(dirs.a), false);
  await Promise.all(Array.from({ length: 10 }, () => S.daftarkan(path.join(path.dirname(dirs.a), "baru"))));
  const r = await S.bacaRegistry();
  assert.equal(r.filter((p) => p.endsWith("baru")).length, 1);
});
