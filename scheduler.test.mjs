import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Penjadwal } from "./scheduler.mjs";

const scheduleInput = (judul, tanggal, waktu) => ({
  judul,
  deskripsi: `Instruksi ${judul}`,
  tanggal,
  waktu,
});

test("jadwal tersimpan dan terdaftar terpisah untuk setiap proyek", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "vibe-jadwal-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const projectA = path.join(root, "proyek-a");
  const projectB = path.join(root, "proyek-b");
  const now = new Date(2030, 0, 1, 0, 0, 0).getTime();
  const tanggal = "2030-01-01";
  const waktu = "01:00";
  const schedulerA = new Penjadwal({ file: path.join(projectA, ".vibe", "jadwal.json"), jam: () => now });
  const schedulerB = new Penjadwal({ file: path.join(projectB, ".vibe", "jadwal.json"), jam: () => now });
  await Promise.all([schedulerA.muat(), schedulerB.muat()]);

  assert.equal((await schedulerA.simpan(scheduleInput("A", tanggal, waktu), projectA)).ok, true);
  assert.equal((await schedulerB.simpan(scheduleInput("B", tanggal, waktu), projectB)).ok, true);
  assert.deepEqual(schedulerA.daftar().map((job) => job.judul), ["A"]);
  assert.deepEqual(schedulerB.daftar().map((job) => job.judul), ["B"]);

  const storedA = JSON.parse(await fs.readFile(path.join(projectA, ".vibe", "jadwal.json"), "utf-8"));
  const storedB = JSON.parse(await fs.readFile(path.join(projectB, ".vibe", "jadwal.json"), "utf-8"));
  assert.deepEqual(storedA.jobs.map((job) => job.projectDir), [projectA]);
  assert.deepEqual(storedB.jobs.map((job) => job.projectDir), [projectB]);

  await schedulerA.gantiFile(path.join(projectB, ".vibe", "jadwal.json"));
  assert.deepEqual(schedulerA.daftar().map((job) => job.judul), ["B"]);
});
