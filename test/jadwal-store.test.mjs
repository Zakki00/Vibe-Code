import test from "node:test";
import assert from "node:assert/strict";
import {
  BATAS_ANTRE_MS,
  CATATAN_ANTRE_BASI,
  CATATAN_TERLEWAT,
  TOLERANSI_MS,
  statusBerikut,
  waktuJalan,
} from "../jadwal-store.mjs";

const job = (status, ekstra = {}) => ({
  tanggal: "2030-01-02",
  waktu: "09:30",
  status,
  ...ekstra,
});

test("waktuJalan memakai tanggal dan waktu lokal yang dijadwalkan", () => {
  const expected = new Date(2030, 0, 2, 9, 30, 0).getTime();
  assert.equal(waktuJalan(job("menunggu")), expected);
});

test("pekerjaan menunggu masuk antrean tepat pada waktu jadwal", () => {
  const due = waktuJalan(job("menunggu"));

  assert.equal(statusBerikut(job("menunggu"), due - 1), null);
  assert.deepEqual(statusBerikut(job("menunggu"), due), { status: "antre", antreSejak: due });
});

test("pekerjaan menunggu terlewat setelah melewati toleransi", () => {
  const due = waktuJalan(job("menunggu"));

  assert.deepEqual(statusBerikut(job("menunggu"), due + TOLERANSI_MS), {
    status: "antre",
    antreSejak: due + TOLERANSI_MS,
  });
  assert.deepEqual(statusBerikut(job("menunggu"), due + TOLERANSI_MS + 1), {
    status: "terlewat",
    catatan: CATATAN_TERLEWAT,
    selesai: due + TOLERANSI_MS + 1,
  });
});

test("pekerjaan antre kedaluwarsa hanya setelah batas antre terlampaui", () => {
  const antreSejak = 1_900_000_000_000;
  const antre = job("antre", { antreSejak });

  assert.equal(statusBerikut(antre, antreSejak + BATAS_ANTRE_MS), null);
  assert.deepEqual(statusBerikut(antre, antreSejak + BATAS_ANTRE_MS + 1), {
    status: "terlewat",
    catatan: CATATAN_ANTRE_BASI,
    selesai: antreSejak + BATAS_ANTRE_MS + 1,
  });
});

test("pekerjaan berjalan tidak diubah oleh pemeriksaan kedaluwarsa", () => {
  assert.equal(statusBerikut(job("berjalan"), Date.now()), null);
});
