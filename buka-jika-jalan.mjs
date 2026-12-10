// Letakkan sebagai impor PERTAMA di start.mjs:  import "./buka-jika-jalan.mjs";
// Bila server Vibe-App sudah aktif (misalnya sebagai proses latar belakang), cukup buka tampilannya
// lalu keluar, tanpa menyalakan ulang server, 9Router, atau Vite.
import net from "node:net";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const aktif = await new Promise((selesai) => {
  const s = net.connect({ port: 3000, host: "127.0.0.1" });
  s.setTimeout(800, () => {
    s.destroy();
    selesai(false);
  });
  s.once("connect", () => {
    s.destroy();
    selesai(true);
  });
  s.once("error", () => selesai(false));
});

if (aktif) {
  const latar = path.join(path.dirname(fileURLToPath(import.meta.url)), "latar.mjs");
  spawnSync(process.execPath, [latar, "buka"], { stdio: "inherit" });
  process.exit(0);
}
