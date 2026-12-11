import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Penjadwal } from "./scheduler.mjs";

const masukan = (judul, tanggal, waktu) => ({ judul, deskripsi: `Instruksi ${judul}`, tanggal, waktu });

test("jadwal tersimpan dan terdaftar terpisah untuk setiap proyek", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "vibe-jadwal-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const a = path.join(root, "proyek-a");
  const b = path.join(root, "proyek-b");
  const now = new Date(2030, 0, 1, 0, 0, 0).getTime();
  const sa = new Penjadwal({ dir: a, jam: () => now });
  const sb = new Penjadwal({ dir: b, jam: () => now });
  await Promise.all([sa.segarkan(), sb.segarkan()]);

  assert.equal((await sa.simpan(masukan("A", "2030-01-01", "01:00"))).ok, true);
  assert.equal((await sb.simpan(masukan("B", "2030-01-01", "01:00"))).ok, true);
  assert.deepEqual(sa.daftar().map((j) => j.judul), ["A"]);
  assert.deepEqual(sb.daftar().map((j) => j.judul), ["B"]);

  const tersimpanA = JSON.parse(await fs.readFile(path.join(a, ".vibe", "jadwal.json"), "utf-8"));
  const tersimpanB = JSON.parse(await fs.readFile(path.join(b, ".vibe", "jadwal.json"), "utf-8"));
  assert.deepEqual(tersimpanA.jobs.map((j) => j.projectDir), [a]);
  assert.deepEqual(tersimpanB.jobs.map((j) => j.projectDir), [b]);

  await sa.gantiProyek(b); // hanya mengganti tampilan UI
  assert.deepEqual(sa.daftar().map((j) => j.judul), ["B"]);
});

test("operasi yang masih berjalan tidak bocor ke proyek tampilan yang baru", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "vibe-jadwal-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const a = path.join(root, "a");
  const b = path.join(root, "b");
  const now = new Date(2030, 0, 1).getTime();
  const s = new Penjadwal({ dir: a, jam: () => now });
  const simpanA = s.simpan(masukan("A", "2030-01-02", "09:00")); // belum selesai ...
  await s.gantiProyek(b); // ... saat tampilan pindah ke B
  assert.equal((await simpanA).ok, true);
  assert.deepEqual(s.daftar(), []); // B tidak menampilkan pekerjaan A
  const disk = JSON.parse(await fs.readFile(path.join(a, ".vibe", "jadwal.json"), "utf-8"));
  assert.equal(disk.jobs.length, 1); // dan A tetap tertulis di berkas A
});
