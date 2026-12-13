import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { ChangeEvent, KeyboardEvent, ReactNode } from "react";
import RobotPixel from "./RobotPixel";
import BorderIzin from "./BorderIzin";
import LoadingAnimasi from "./LoadingAnimasi";

const RenderWithThinking = lazy(() => import("./MarkdownRenderer"));

type Masukan = Record<string, unknown>;
type Lampiran = {
  nama: string;
  tipe: string;
  data: string;
  pratinjau?: string;
};
type LampiranItem = {
  nama: string;
  tipe?: string;
  url?: string;
  data?: string;
  pratinjau?: string;
};
type Item =
  | { k: "saya"; teks: string; lampiran?: LampiranItem[] }
  | { k: "ai"; teks: string; durasiDetik?: number }
  | { k: "info"; teks: string }
  | { k: "error"; teks: string }
  | {
      k: "alat";
      id: string;
      nama: string;
      ringkas: string;
      detail: string;
      input: Masukan;
      selesai: boolean;
      galat: boolean;
    };
type Sesi = { id: string; judul: string; waktu: string };
type Izin = { id: string; alat: string; input: Masukan };
type StatusJadwal =
  | "menunggu"
  | "antre"
  | "berjalan"
  | "selesai"
  | "gagal"
  | "terlewat";
type PekerjaanTerjadwal = {
  id: string;
  judul: string;
  deskripsi: string;
  tanggal: string;
  waktu: string;
  // Model dan effort milik pekerjaan ini. Tidak pernah mengubah pengaturan header Vibe-App.
  model?: string;
  effort?: string;
  // Diisi server:
  projectDir?: string;
  status?: StatusJadwal;
  catatan?: string;
  mulai?: number;
  selesai?: number;
  adaRiwayat?: boolean; // ada riwayat percakapan yang bisa dilihat (pekerjaan selesai/gagal)
};
// Gaya per status. Mendatang = kuning-oranye, Berhasil = hijau, Gagal = merah.
// Jendela jadwal yang ditanam sebagai panel kanan di jendela Vibe-App biasa (?jadwal=1&sisip=1): header disembunyikan
// dan daftar jadwal tidak dibuka otomatis, karena yang ditampilkan adalah chat pekerjaan yang sedang berjalan.
const MODE_SISIP = (() => {
  try {
    const q = new URLSearchParams(location.search);
    return q.get("jadwal") === "1" && q.get("sisip") === "1";
  } catch {
    return false;
  }
})();

const LABEL_STATUS: Record<
  StatusJadwal,
  { teks: string; lencana: string; kartu: string; garis: string; kotak: string }
> = {
  menunggu: {
    teks: "Mendatang",
    lencana: "border-amber-400/40 bg-amber-400/10 text-amber-300",
    kartu:
      "border-amber-400/25 bg-gradient-to-br from-amber-500/[0.09] to-neutral-950/60 hover:border-amber-400/45",
    garis: "bg-amber-400",
    kotak: "border-amber-400/30 bg-amber-400/[0.07] text-amber-100",
  },
  antre: {
    teks: "Menunggu jendela",
    lencana: "border-violet-400/40 bg-violet-400/10 text-violet-300",
    kartu:
      "border-violet-400/25 bg-gradient-to-br from-violet-500/[0.08] to-neutral-950/60 hover:border-violet-400/45",
    garis: "bg-violet-400",
    kotak: "border-violet-400/30 bg-violet-400/[0.07] text-violet-100",
  },
  berjalan: {
    teks: "Berjalan",
    lencana: "border-sky-400/40 bg-sky-400/10 text-sky-300",
    kartu:
      "border-sky-400/30 bg-gradient-to-br from-sky-500/[0.09] to-neutral-950/60 hover:border-sky-400/50",
    garis: "bg-sky-400",
    kotak: "border-sky-400/30 bg-sky-400/[0.07] text-sky-100",
  },
  selesai: {
    teks: "Berhasil",
    lencana: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
    kartu:
      "border-emerald-400/25 bg-gradient-to-br from-emerald-500/[0.09] to-neutral-950/60 hover:border-emerald-400/45",
    garis: "bg-emerald-400",
    kotak: "border-emerald-400/30 bg-emerald-400/[0.07] text-emerald-100",
  },
  gagal: {
    teks: "Gagal",
    lencana: "border-red-400/40 bg-red-400/10 text-red-300",
    kartu:
      "border-red-400/25 bg-gradient-to-br from-red-500/[0.09] to-neutral-950/60 hover:border-red-400/45",
    garis: "bg-red-400",
    kotak: "border-red-400/30 bg-red-400/[0.07] text-red-100",
  },
  terlewat: {
    teks: "Terlewat",
    lencana: "border-neutral-500/40 bg-neutral-500/10 text-neutral-300",
    kartu:
      "border-neutral-600/60 bg-gradient-to-br from-neutral-500/[0.06] to-neutral-950/60 hover:border-neutral-500",
    garis: "bg-neutral-500",
    kotak: "border-neutral-500/40 bg-neutral-500/[0.07] text-neutral-200",
  },
};
type FormJadwal = {
  mode: "buat" | "edit" | "lihat";
  pekerjaan: PekerjaanTerjadwal;
};

const KATA = ["Memahami pertanyaan", "Memproses", "Menyusun jawaban"];
const DAFTAR_EFFORT = ["low", "medium", "high", "xhigh"];

const MAKS_BYTE = 10 * 1024 * 1024;
const MAKS_LAMPIRAN = 5;
const TIPE_GAMBAR = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const BATAS_PANJANG_PESAN = 200; // batas untuk "Tampilkan Lebih Banyak"

const bacaBerkas = (f: File) =>
  new Promise<Lampiran>((ok, gagal) => {
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      ok({
        nama: f.name || "gambar.png",
        tipe: f.type,
        data: url.split(",")[1] ?? "",
        pratinjau: TIPE_GAMBAR.includes(f.type) ? url : undefined,
      });
    };
    r.onerror = () => gagal(r.error);
    r.readAsDataURL(f);
  });

const PERINTAH = [
  { nama: "/help", ket: "Tampilkan daftar perintah" },
  { nama: "/new", ket: "Mulai sesi baru (riwayat lama tetap tersimpan)" },
  { nama: "/clear", ket: "Sama seperti /new" },
  { nama: "/effort", ket: "Lihat atau ganti effort, contoh: /effort medium" },
  { nama: "/resume", ket: "Pilih dan lanjutkan sesi lama di folder ini" },
  { nama: "/jadwalkan", ket: "Kelola pekerjaan terjadwal" },
  {
    nama: "/model",
    ket: "Lihat atau ganti model, contoh: /model kr/deepseek-3.2",
  },
  {
    nama: "/project",
    ket: "Lihat atau ganti folder proyek, contoh: /project D:\\proyek",
  },
  {
    nama: "/memory",
    ket: "Info file CLAUDE.md (ingatan proyek) di folder ini",
  },
  { nama: "/9router", ket: "Buka dashboard 9Router" },
  { nama: "/tools", ket: "Tampilkan tool yang tersedia di sesi ini" },
];

const MAKS_TINGGI_INPUT = 260; // sekitar 10 baris

type Simpanan = Array<Record<string, unknown>>;
const pulihkan = (daftar: Simpanan): Item[] =>
  daftar.map((x) =>
    x.k === "alat"
      ? ({ ...x, ...ringkasAlat(String(x.nama), x.input as Masukan) } as Item)
      : (x as Item),
  );

const waktuSingkat = (iso: string) =>
  new Date(iso).toLocaleString("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
  });

const formatDurasi = (totalDetik: number) => {
  const jam = Math.floor(totalDetik / 3600);
  const menit = Math.floor((totalDetik % 3600) / 60);
  const detik = totalDetik % 60;
  if (jam > 0) return `${jam} jam ${menit} menit ${detik} detik`;
  if (menit > 0) return `${menit} menit ${detik} detik`;
  return `${detik} detik`;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const namaFile = (p: string) => p.split(/[\\/]/).pop() || p;

function ringkasAlat(nama: string, input: Masukan) {
  const f = str(input.file_path);
  switch (nama) {
    case "Read":
      return { ringkas: `Membaca ${namaFile(f)}`, detail: f };
    case "Write":
      return { ringkas: `Menulis ${namaFile(f)}`, detail: f };
    case "Edit":
      return { ringkas: `Mengubah ${namaFile(f)}`, detail: f };
    case "Glob":
      return { ringkas: "Mencari file", detail: str(input.pattern) };
    case "Grep":
      return { ringkas: "Mencari teks", detail: str(input.pattern) };
    case "Bash":
    case "PowerShell": {
      const perintah =
        str(input.command) ||
        str(input.script) ||
        str(input.code) ||
        str(input.cmd);
      return {
        ringkas:
          nama === "PowerShell"
            ? "Menjalankan PowerShell"
            : "Menjalankan perintah",
        detail: perintah || JSON.stringify(input, null, 2),
      };
    }
    default:
      return {
        ringkas: nama,
        detail: Object.keys(input).length ? JSON.stringify(input, null, 2) : "",
      };
  }
}

const Diff = memo(function Diff({
  lama,
  baru,
}: {
  lama: string;
  baru: string;
}) {
  const baris = (t: string) => (t === "" ? [] : t.split("\n"));
  const lamaLines = baris(lama);
  const baruLines = baris(baru);

  return (
    <div className="scroll-halus max-h-72 overflow-auto rounded-lg bg-neutral-950 font-mono text-xs">
      <div className="flex">
        {/* Kolom lama (removed) */}
        <div className="flex-1">
          {lamaLines.map((b, i) => (
            <div
              key={"l" + i}
              className="flex bg-red-950/30 border-l-2 border-red-700"
            >
              <span className="w-12 shrink-0 select-none bg-red-950/50 px-2 py-1 text-right text-red-600">
                {i + 1}
              </span>
              <span className="px-3 py-1 text-red-200 whitespace-pre-wrap flex-1">
                - {b}
              </span>
            </div>
          ))}
        </div>

        {/* Kolom baru (added) */}
        <div className="flex-1">
          {baruLines.map((b, i) => (
            <div
              key={"b" + i}
              className="flex bg-green-950/30 border-l-2 border-green-700"
            >
              <span className="w-12 shrink-0 select-none bg-green-950/50 px-2 py-1 text-right text-green-600">
                {i + 1}
              </span>
              <span className="px-3 py-1 text-green-200 whitespace-pre-wrap flex-1">
                + {b}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
});

const IsiAlat = memo(function IsiAlat({
  nama,
  input,
}: {
  nama: string;
  input: Masukan;
}) {
  if (nama === "Edit")
    return <Diff lama={str(input.old_string)} baru={str(input.new_string)} />;
  if (nama === "Write") return <Diff lama="" baru={str(input.content)} />;
  const teks =
    nama === "Bash" ? str(input.command) : JSON.stringify(input, null, 2);
  return (
    <div className="overflow-hidden rounded-xl border border-neutral-700/80 bg-[#151515]">
      {nama === "Bash" && (
        <div className="flex items-center justify-between border-b border-neutral-800 px-3 py-2 text-[11px] text-neutral-400">
          <span className="font-medium text-neutral-300">
            Perintah yang akan dijalankan
          </span>
          <span className="rounded bg-neutral-800 px-1.5 py-0.5 font-mono text-neutral-400">
            bash
          </span>
        </div>
      )}
      <pre className="scroll-halus max-h-56 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] p-3 font-mono text-[12px] leading-5 text-neutral-200">
        {teks}
      </pre>
    </div>
  );
});

const ikonProps = {
  viewBox: "0 0 24 24",
  className: "h-4 w-4",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

const IkonUlang = () => (
  <svg {...ikonProps}>
    <path d="M3 12a9 9 0 0 1 15.5-6.3L21 8" />
    <path d="M21 3v5h-5" />
    <path d="M21 12a9 9 0 0 1-15.5 6.3L3 16" />
    <path d="M3 21v-5h5" />
  </svg>
);
const IkonEdit = () => (
  <svg {...ikonProps}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);
const IkonSalin = () => (
  <svg {...ikonProps}>
    <rect x="9" y="9" width="13" height="13" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);
const IkonCentang = () => (
  <svg {...ikonProps}>
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

function TombolAksi({
  judul,
  onClick,
  children,
}: {
  judul: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      title={judul}
      className="rounded-md p-1.5 text-neutral-500 transition-colors hover:bg-neutral-800 hover:text-neutral-200"
    >
      {children}
    </button>
  );
}
function PesanUser({
  teks,
  lampiran,
  expanded,
  onToggleExpand,
  onEdit,
  onCopy,
  onRegenerate,
  setViewerGambar,
}: {
  teks: string;
  lampiran?: LampiranItem[];
  expanded: boolean;
  onToggleExpand: () => void;
  onEdit?: (teksBaru: string) => void;
  onCopy?: () => void;
  onRegenerate?: () => void;
  setViewerGambar: (val: { url: string; nama: string } | null) => void;
}) {
  const [mengedit, setMengedit] = useState(false);
  const [tersalin, setTersalin] = useState(false);
  const [draf, setDraf] = useState(teks);
  const panjang = teks.length;
  const cukupPanjang = panjang > BATAS_PANJANG_PESAN;
  const tampilkan =
    cukupPanjang && !expanded
      ? teks.slice(0, BATAS_PANJANG_PESAN) + "..."
      : teks;

  if (mengedit)
    return (
      <div className="mb-4 flex justify-end">
        <div className="w-full max-w-[85%] space-y-2 rounded-2xl bg-neutral-700 p-3">
          <textarea
            autoFocus
            value={draf}
            onChange={(e) => setDraf(e.target.value)}
            rows={Math.min(10, draf.split("\n").length + 1)}
            className="w-full resize-none rounded-lg bg-neutral-800 px-3 py-2 outline-none"
          />
          <div className="flex justify-end gap-2">
            <button
              onClick={() => {
                setMengedit(false);
                setDraf(teks);
              }}
              className="rounded-lg bg-neutral-600 px-3 py-1 text-xs hover:bg-neutral-500"
            >
              Batal
            </button>
            <button
              onClick={() => {
                const t = draf.trim();
                if (t && t !== teks) onEdit?.(t);
                setMengedit(false);
              }}
              className="rounded-lg bg-orange-600 px-3 py-1 text-xs hover:bg-orange-500"
            >
              Kirim Ulang
            </button>
          </div>
        </div>
      </div>
    );

  return (
    <div className="group mb-4 flex flex-col items-end gap-1">
      <div className="max-w-[85%] space-y-2 rounded-2xl bg-neutral-700 px-4 py-2">
        {lampiran && lampiran.length > 0 && (
          <div className="flex max-w-full flex-row flex-nowrap gap-2 overflow-x-auto pb-1">
            {lampiran.map((item, j) => (
              <span key={j} className="max-w-full shrink-0">
                {item.url && item.tipe?.startsWith("image/") ? (
                  <img
                    src={item.url}
                    alt={item.nama}
                    className="h-auto max-h-64 max-w-[min(70vw,24rem)] rounded-lg object-contain cursor-zoom-in hover:opacity-90 transition-opacity sm:max-w-[min(60vw,24rem)]"
                    onClick={() =>
                      item.url &&
                      setViewerGambar({ url: item.url, nama: item.nama })
                    }
                    title="Klik untuk memperbesar"
                  />
                ) : item.url &&
                  (item.tipe === "application/pdf" ||
                    item.nama.endsWith(".pdf")) ? (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-md bg-neutral-600 px-2 py-0.5 text-xs hover:bg-neutral-500"
                    title="Buka PDF"
                  >
                    📄 {item.nama}
                  </a>
                ) : item.url &&
                  (item.tipe?.startsWith("text/") ||
                    item.nama.match(
                      /\.(md|txt|json|js|ts|jsx|tsx|py|rs|go|java|c|cpp|html|css|scss|yml|yaml|xml|sql|sh|bat|ps1)$/i,
                    )) ? (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-md bg-neutral-600 px-2 py-0.5 text-xs hover:bg-neutral-500"
                    title="Buka file teks"
                  >
                    📝 {item.nama}
                  </a>
                ) : (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-md bg-neutral-600 px-2 py-0.5 text-xs hover:bg-neutral-500"
                    title="Unduh file"
                  >
                    📎 {item.nama}
                  </a>
                )}
              </span>
            ))}
          </div>
        )}
        <div className="whitespace-pre-wrap">{tampilkan}</div>
        {cukupPanjang && (
          <button
            onClick={onToggleExpand}
            className="text-xs text-neutral-300 hover:text-neutral-100 hover:underline"
          >
            {expanded
              ? "Tampilkan Lebih Sedikit"
              : `Tampilkan Lebih Banyak (${panjang} karakter)`}
          </button>
        )}
      </div>

      {/* Baris tombol: selalu menempati ruang, hanya transparansinya yang berubah */}
      <div className="flex gap-0.5 pr-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        {onRegenerate && (
          <TombolAksi judul="Ulangi" onClick={onRegenerate}>
            <IkonUlang />
          </TombolAksi>
        )}
        {onEdit && (
          <TombolAksi
            judul="Edit pesan"
            onClick={() => {
              setDraf(teks);
              setMengedit(true);
            }}
          >
            <IkonEdit />
          </TombolAksi>
        )}
        {onCopy && (
          <TombolAksi
            judul="Salin"
            onClick={() => {
              onCopy();
              setTersalin(true);
              window.setTimeout(() => setTersalin(false), 1500);
            }}
          >
            {tersalin ? <IkonCentang /> : <IkonSalin />}
          </TombolAksi>
        )}
      </div>
    </div>
  );
}

function PesanAI({
  teks,
  durasiDetik,
  onCopy,
  onRegenerate,
}: {
  teks: string;
  durasiDetik?: number;
  onCopy?: () => void;
  onRegenerate?: () => void;
}) {
  return (
    <div className="min-w-0 text-neutral-200 space-y-2 group">
      <Suspense
        fallback={<div className="whitespace-pre-wrap">{teks || "..."}</div>}
      >
        <RenderWithThinking teks={teks} />
      </Suspense>
      {durasiDetik !== undefined && (
        <div className="text-xs text-neutral-500">
          Dijawab dalam {formatDurasi(durasiDetik)}
        </div>
      )}

      <div className="flex gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        {onCopy && (
          <TombolAksi judul="Salin" onClick={onCopy}>
            <IkonSalin />
          </TombolAksi>
        )}
        {onRegenerate && (
          <TombolAksi judul="Ulangi" onClick={onRegenerate}>
            <IkonUlang />
          </TombolAksi>
        )}
      </div>
    </div>
  );
}

// Mengikuti lebar jendela; dipakai agar panel jadwal berdampingan dengan chat di layar lebar.
// Ukuran jendela saat ini (lebar dan tinggi), diperbarui saat jendela diubah ukurannya atau dibagi dengan aplikasi lain.
function useUkuranJendela() {
  const [ukuran, setUkuran] = useState(() => ({
    lebar: window.innerWidth,
    tinggi: window.innerHeight,
  }));
  useEffect(() => {
    const ubah = () =>
      setUkuran({ lebar: window.innerWidth, tinggi: window.innerHeight });
    ubah();
    window.addEventListener("resize", ubah);
    return () => window.removeEventListener("resize", ubah);
  }, []);
  return ukuran;
}

function useLayarLebar(minLebar: number) {
  const query = `(min-width: ${minLebar}px)`;
  const [lebar, setLebar] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const ubah = () => setLebar(mql.matches);
    ubah();
    mql.addEventListener("change", ubah);
    return () => mql.removeEventListener("change", ubah);
  }, [query]);
  return lebar;
}

const formatJadwal = (p: PekerjaanTerjadwal) => {
  const d = new Date(`${p.tanggal}T${p.waktu || "00:00"}`);
  if (Number.isNaN(d.getTime())) return `${p.tanggal} · ${p.waktu}`;
  const tanggal = d.toLocaleDateString("id-ID", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return `${tanggal} · ${p.waktu}`;
};

const formatWaktu = (ms: number) => {
  const d = new Date(ms);
  const tanggal = d.toLocaleDateString("id-ID", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return `${tanggal}, ${dua(d.getHours())}:${dua(d.getMinutes())}:${dua(d.getSeconds())}`;
};

const durasiTeks = (mulai: number, selesai: number) => {
  const detik = Math.max(0, Math.round((selesai - mulai) / 1000));
  const m = Math.floor(detik / 60);
  const s = detik % 60;
  return m > 0 ? `${m} menit ${s} detik` : `${s} detik`;
};

// Penjelasan singkat hasil sebuah pekerjaan, ditampilkan pada detail.
function uraianHasil(
  p: PekerjaanTerjadwal,
): { judul: string; teks: string; rincian?: string } | null {
  const catatan = (p.catatan ?? "").trim();
  switch (p.status) {
    case "selesai":
      return {
        judul: "Pekerjaan berhasil dikerjakan",
        teks:
          p.mulai && p.selesai
            ? `Dimulai ${formatWaktu(p.mulai)} dan selesai ${formatWaktu(p.selesai)} (${durasiTeks(p.mulai, p.selesai)}).`
            : "Pekerjaan telah selesai dikerjakan.",
        rincian: catatan ? `Ringkasan jawaban asisten: ${catatan}` : undefined,
      };
    case "gagal":
      return {
        judul: "Pekerjaan gagal",
        teks:
          p.mulai && p.selesai
            ? `Dimulai ${formatWaktu(p.mulai)} lalu berhenti ${formatWaktu(p.selesai)}.`
            : "Pekerjaan tidak sempat dikerjakan.",
        rincian: `Penyebab: ${catatan || "tidak tercatat."}`,
      };
    case "terlewat":
      return {
        judul: "Pekerjaan terlewat",
        teks:
          catatan ||
          "Pekerjaan dilewati karena Vibe-App tidak aktif pada waktunya.",
      };
    case "berjalan":
      return {
        judul: "Sedang dikerjakan",
        teks: p.mulai
          ? `Dimulai ${formatWaktu(p.mulai)}.`
          : "Asisten sedang mengerjakan pekerjaan ini.",
      };
    case "antre":
      return {
        judul: "Waktunya sudah tiba",
        teks: "Menunggu jendela Vibe-App mengambil pekerjaan ini.",
      };
    default:
      return null;
  }
}

// Baris singkat hasil untuk kartu daftar.
// Ikon kecil di depan ringkasan hasil pada kartu pekerjaan.
function IkonRingkas({ status }: { status: StatusJadwal }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-3 w-3 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {status === "selesai" ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m8 12.5 2.8 2.8L16 9.5" />
        </>
      ) : status === "gagal" ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7.5v5.5M12 16.5v.01" />
        </>
      ) : status === "terlewat" ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M8.5 12h7" />
        </>
      ) : status === "berjalan" ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m10.5 9 4 3-4 3z" />
        </>
      ) : (
        <path d="M5 7h14M5 12h14M5 17h9" />
      )}
    </svg>
  );
}

function hasilSingkat(p: PekerjaanTerjadwal): string | null {
  const catatan = (p.catatan ?? "").trim();
  if (p.status === "selesai") {
    return p.mulai && p.selesai
      ? `Selesai dalam ${durasiTeks(p.mulai, p.selesai)}`
      : "Selesai dikerjakan";
  }
  if (p.status === "gagal")
    return catatan ? `Gagal: ${catatan}` : "Gagal dikerjakan";
  if (p.status === "terlewat") return "Dilewati karena Vibe-App tidak aktif";
  if (p.status === "berjalan") return "Sedang dikerjakan asisten…";
  if (p.status === "antre") return "Menunggu jendela Vibe-App";
  return null;
}

const dua = (n: number) => String(n).padStart(2, "0");
const tanggalLokal = (d: Date) =>
  `${d.getFullYear()}-${dua(d.getMonth() + 1)}-${dua(d.getDate())}`;
const jamLokal = (d: Date) => `${dua(d.getHours())}:${dua(d.getMinutes())}`;
// Pekerjaan harus dijadwalkan setelah saat ini.
const sudahLewat = (tanggal: string, waktu: string, sekarang: Date) =>
  !!tanggal &&
  !!waktu &&
  new Date(`${tanggal}T${waktu}`).getTime() <= sekarang.getTime();

const KOLOM_JADWAL =
  "w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-neutral-100 outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-400/20 read-only:text-neutral-300";
const TOMBOL_SEKUNDER =
  "rounded-lg border border-neutral-700 px-4 py-2 text-sm text-neutral-300 transition-colors hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400";
const TOMBOL_BAHAYA =
  "rounded-lg border border-red-900/80 px-4 py-2 text-sm text-red-300 transition-colors hover:bg-red-950/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400";

// Tetap terpasang sebentar setelah `aktif` mati, supaya animasi keluar sempat berjalan.
function useTertunda(aktif: boolean, ms: number) {
  const [terpasang, setTerpasang] = useState(aktif);
  useEffect(() => {
    if (aktif) {
      setTerpasang(true);
      return;
    }
    const t = setTimeout(() => setTerpasang(false), ms);
    return () => clearTimeout(t);
  }, [aktif, ms]);
  return terpasang || aktif;
}

const TOMBOL_ITEM =
  "min-w-[3.25rem] rounded-md border px-2.5 py-0.5 text-center text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-40 ";

// Dua kartu: daftar pekerjaan di atas, formulir di bawah. Selama formulir buat/edit aktif,
// kartu daftar dikunci agar isian diselesaikan atau dibatalkan lebih dulu.
function PanelJadwal({
  daftar,
  form,
  setForm,
  onSimpan,
  onHapus,
  onRiwayat,
  onTutup,
  galat,
  folderSaatIni,
  modelSaatIni,
  daftarModel,
  effortSaatIni,
  penuh,
}: {
  daftar: PekerjaanTerjadwal[];
  form: FormJadwal | null;
  setForm: (f: FormJadwal | null) => void;
  onSimpan: () => void;
  onHapus: (id: string) => void;
  onRiwayat: (id: string) => void;
  onTutup: () => void;
  galat: string | null;
  folderSaatIni: string;
  // Hanya nilai awal pilihan di formulir; pekerjaan menyimpan pilihannya sendiri.
  modelSaatIni: string;
  daftarModel: string[];
  effortSaatIni: string;
  // true bila panel berada di sisi kanan layar lebar: kartu daftar dan kartu isi data masing-masing separuh tinggi panel.
  penuh?: boolean;
}) {
  const aktif = (p: PekerjaanTerjadwal) =>
    !p.status || ["menunggu", "antre", "berjalan"].includes(p.status);
  const kunci = (p: PekerjaanTerjadwal) => `${p.tanggal}T${p.waktu}`;
  const urut = [
    ...daftar.filter(aktif).sort((a, b) => kunci(a).localeCompare(kunci(b))),
    ...daftar
      .filter((p) => !aktif(p))
      .sort((a, b) => kunci(b).localeCompare(kunci(a))),
  ];
  const formRef = useRef<HTMLElement>(null);
  const lihat = form?.mode === "lihat";
  const hasil = form ? uraianHasil(form.pekerjaan) : null;
  const terkunci = form?.mode === "buat" || form?.mode === "edit";
  const idForm = form?.pekerjaan.id;
  const modeForm = form?.mode;

  // Waktu "sekarang" diperbarui berkala agar batas jam ikut maju selama formulir terbuka.
  const [sekarang, setSekarang] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setSekarang(new Date()), 15000);
    return () => clearInterval(t);
  }, []);
  const hariIni = tanggalLokal(sekarang);
  const menit = new Date(sekarang.getTime() + 60000);
  const mengisi = form !== null && !lihat;
  const hariIniDipilih = mengisi && form.pekerjaan.tanggal === hariIni;
  // Jam minimal hanya berlaku bila tanggal yang dipilih hari ini (dan menit berikutnya masih hari ini).
  const waktuMin =
    hariIniDipilih && tanggalLokal(menit) === hariIni
      ? jamLokal(menit)
      : undefined;
  const lewat =
    mengisi &&
    sudahLewat(form.pekerjaan.tanggal, form.pekerjaan.waktu, sekarang);

  const modelForm = form?.pekerjaan.model ?? "";
  const effortForm = form?.pekerjaan.effort ?? "";
  const dasarModel = daftarModel.length
    ? daftarModel
    : modelSaatIni
      ? [modelSaatIni]
      : [];
  const opsiModel =
    !modelForm || dasarModel.includes(modelForm)
      ? dasarModel
      : [modelForm, ...dasarModel];

  // Saat formulir dibuka, gulir ke kartu formulir di bawah daftar.
  useEffect(() => {
    if (!idForm) return;
    const pelan = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    formRef.current?.scrollIntoView({
      behavior: pelan ? "auto" : "smooth",
      block: "nearest",
    });
  }, [idForm, modeForm]);

  const ubah =
    (kolom: "judul" | "deskripsi" | "tanggal" | "waktu" | "model" | "effort") =>
    (
      e: ChangeEvent<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
      >,
    ) => {
      if (form)
        setForm({
          ...form,
          pekerjaan: { ...form.pekerjaan, [kolom]: e.target.value },
        });
    };
  const kosongkan = () => {
    if (form)
      setForm({
        ...form,
        pekerjaan: {
          ...form.pekerjaan,
          judul: "",
          deskripsi: "",
          tanggal: "",
          waktu: "",
        },
      });
  };
  const buka = (mode: FormJadwal["mode"], pekerjaan: PekerjaanTerjadwal) =>
    setForm({ mode, pekerjaan });

  return (
    <div
      className={
        "mx-auto w-full " +
        (penuh
          ? "grid h-full gap-3 " +
            // Saat mengisi: formulir mengambil tinggi isinya, daftar (terkunci) memakai sisanya dan terpotong,
            // sehingga panel tidak lebih tinggi dari jendela dan scrollbar tidak muncul.
            (terkunci
              ? "grid-rows-[minmax(4.5rem,1fr)_auto]"
              : "grid-rows-[1fr_1fr]")
          : "space-y-3")
      }
    >
      {/* Kartu 1: daftar pekerjaan */}
      <section
        aria-labelledby="schedule-list-title"
        className={
          "overflow-hidden rounded-[1.4rem] border border-neutral-700/80 bg-neutral-900/95 shadow-[0_24px_80px_rgba(0,0,0,0.38)] " +
          (penuh
            ? "flex flex-col " + (terkunci ? "min-h-0" : "min-h-fit")
            : "shrink-0")
        }
      >
        <header className="relative flex shrink-0 items-center justify-between overflow-hidden border-b border-neutral-700/80 bg-gradient-to-br from-neutral-800 to-neutral-900 px-4 py-3 sm:px-5">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-8 -top-20 h-52 w-52 rounded-full border border-orange-400/10"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-1 top-0 h-36 w-36 rounded-full border border-orange-400/[0.07]"
          />
          <div className="relative flex min-w-0 items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-orange-400/20 bg-orange-400/10 text-orange-300">
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
            </span>
            <div className="min-w-0">
              <h1
                id="schedule-list-title"
                className="text-base font-semibold tracking-tight text-white sm:text-lg"
              >
                Pekerjaan terjadwal
              </h1>
              <p className="mt-0.5 text-xs text-neutral-400">
                Dijalankan otomatis sesuai waktu.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onTutup}
            disabled={terkunci}
            title={terkunci ? "Simpan atau batalkan isian dulu" : undefined}
            className="relative ml-3 shrink-0 rounded-lg border border-neutral-700 px-3 py-1.5 text-sm text-neutral-300 transition-colors hover:border-neutral-500 hover:bg-neutral-700/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-neutral-700 disabled:hover:bg-transparent"
          >
            Tutup
            <kbd className="ml-2 hidden rounded border border-neutral-600 px-1.5 py-0.5 font-sans text-[10px] text-neutral-400 sm:inline">
              Esc
            </kbd>
          </button>
        </header>

        <div
          className={
            penuh ? "flex min-h-0 grow flex-col gap-3 p-4" : "space-y-3 p-4"
          }
        >
          {galat && !form && (
            <p
              role="alert"
              className="rounded-lg border border-red-900/70 bg-red-950/40 px-3 py-2 text-sm text-red-200"
            >
              {galat}
            </p>
          )}

          {urut.length === 0 ? (
            <div className="grid min-h-44 place-items-center rounded-xl border border-dashed border-neutral-700 bg-neutral-950/50 px-5 text-center text-neutral-400">
              <p>Tidak ada pekerjaan yang dijadwalkan</p>
            </div>
          ) : (
            // Tinggi daftar dibatasi untuk 3 item (3 x 4.5rem + 2 celah 0.5rem + padding 0.25rem).
            // Scrollbar hanya muncul di dalam daftar ini bila pekerjaan lebih dari 3.
            <ul
              className={
                (terkunci
                  ? "overflow-hidden "
                  : "scroll-tipis overflow-y-auto ") +
                "p-0.5 transition-opacity " +
                (penuh
                  ? (terkunci ? "flex min-h-0 " : "flex min-h-[16.25rem] ") +
                    "grow basis-0 flex-col gap-2 "
                  : (terkunci ? "max-h-[15.25rem] " : "max-h-[23rem] ") +
                    "space-y-2 ") +
                (terkunci ? "opacity-70" : "")
              }
            >
              {urut.map((p) => {
                const st = LABEL_STATUS[p.status ?? "menunggu"];
                const ringkas = hasilSingkat(p);
                const dapatEdit = (p.status ?? "menunggu") === "menunggu";
                const dapatHapus = p.status !== "berjalan";
                return (
                  <li
                    key={p.id}
                    className={
                      // Tinggi item tidak bergantung pada formulir: tiga item membagi tinggi daftar sama rata.
                      "group relative flex shrink-0 overflow-hidden rounded-lg border pl-5 pr-3 shadow-sm shadow-black/20 transition-colors " +
                      (penuh
                        ? "max-h-[9rem] min-h-[5rem] basis-[calc((100%-1rem)/3)] py-2 "
                        : "h-[7.25rem] py-2 ") +
                      st.kartu +
                      (form?.pekerjaan.id === p.id
                        ? " ring-1 ring-orange-400/70"
                        : "")
                    }
                  >
                    <span
                      aria-hidden="true"
                      className={
                        "absolute inset-y-2.5 left-2 w-1 rounded-full " +
                        st.garis
                      }
                    />
                    <div
                      className={
                        "grid w-full grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_1fr_auto] items-center gap-x-3 gap-y-1"
                      }
                    >
                      <h2
                        title={p.judul}
                        className="truncate text-sm font-semibold text-neutral-50"
                      >
                        {p.judul}
                      </h2>
                      <span
                        className={
                          "inline-flex shrink-0 items-center gap-1.5 justify-self-end rounded-full border px-2 py-0.5 text-[11px] font-medium " +
                          st.lencana
                        }
                      >
                        <span
                          aria-hidden="true"
                          className={
                            "h-1.5 w-1.5 rounded-full " +
                            st.garis +
                            (p.status === "berjalan" ? " animate-pulse" : "")
                          }
                        />
                        {st.teks}
                      </span>
                      <p className="flex min-w-0 items-center gap-1.5 text-xs text-neutral-400">
                        <svg
                          viewBox="0 0 24 24"
                          className="h-3 w-3 shrink-0"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <rect x="3" y="5" width="18" height="16" rx="3" />
                          <path d="M3 10h18M8 3v4M16 3v4" />
                        </svg>
                        <span className="truncate">{formatJadwal(p)}</span>
                      </p>
                      <p
                        title={ringkas ?? p.deskripsi}
                        className={
                          "col-start-1 row-start-3 flex min-w-0 items-center gap-1.5 text-xs " +
                          (!ringkas
                            ? "text-neutral-500"
                            : p.status === "selesai"
                              ? "text-emerald-200/90"
                              : p.status === "gagal"
                                ? "text-red-300/90"
                                : "text-neutral-300")
                        }
                      >
                        <IkonRingkas status={p.status ?? "menunggu"} />
                        <span className="truncate">
                          {ringkas ?? p.deskripsi}
                        </span>
                      </p>
                      <div className="col-start-2 row-start-3 flex gap-1.5">
                        <button
                          type="button"
                          disabled={terkunci}
                          onClick={() => {
                            // Kartu detail di bawah daftar tetap dibuka; riwayat percakapan ikut tampil di chat.
                            buka("lihat", p);
                            if (
                              p.adaRiwayat &&
                              (p.status === "selesai" || p.status === "gagal")
                            )
                              onRiwayat(p.id);
                          }}
                          className={
                            TOMBOL_ITEM +
                            "border-neutral-600 text-neutral-200 hover:bg-neutral-800 focus-visible:ring-orange-400 disabled:hover:bg-transparent"
                          }
                        >
                          Lihat
                        </button>
                        {dapatEdit && (
                          <button
                            type="button"
                            disabled={terkunci}
                            onClick={() => buka("edit", p)}
                            className={
                              TOMBOL_ITEM +
                              "border-neutral-600 text-neutral-200 hover:bg-neutral-800 focus-visible:ring-orange-400 disabled:hover:bg-transparent"
                            }
                          >
                            Edit
                          </button>
                        )}
                        {dapatHapus && (
                          <button
                            type="button"
                            disabled={terkunci}
                            onClick={() => onHapus(p.id)}
                            className={
                              TOMBOL_ITEM +
                              "border-red-900/80 text-red-300 hover:bg-red-950/60 focus-visible:ring-red-400 disabled:hover:bg-transparent"
                            }
                          >
                            Hapus
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <button
            type="button"
            disabled={terkunci}
            onClick={() =>
              buka("buat", {
                id: crypto.randomUUID(),
                judul: "",
                deskripsi: "",
                tanggal: "",
                waktu: "",
                model: modelSaatIni,
                effort: effortSaatIni,
              })
            }
            className="w-full shrink-0 rounded-xl bg-orange-500 px-4 py-2 font-semibold text-neutral-950 transition-colors hover:bg-orange-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-300 focus-visible:ring-offset-2 focus-visible:ring-offset-neutral-900 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-orange-500"
          >
            Buat pekerjaan
          </button>
          <p className="text-center text-[11px] leading-4 text-neutral-500">
            Hanya penjaga ringan yang berjalan. Vibe-App dan 9Router menyala
            saat ada pekerjaan.
          </p>
        </div>
      </section>

      {/* Kartu 2: formulir, hanya tampil saat membuat, mengedit, atau melihat detail */}
      {form && (
        <section
          ref={formRef}
          key={`${form.mode}-${form.pekerjaan.id}`}
          aria-labelledby="schedule-form-title"
          className="jadwal-naik flex min-h-fit shrink-0 grow flex-col overflow-hidden rounded-[1.4rem] border border-neutral-700/80 bg-neutral-900/95 shadow-[0_24px_80px_rgba(0,0,0,0.38)]"
        >
          <header className="border-b border-neutral-700/80 px-4 py-3 sm:px-5">
            <div className="flex items-center justify-between gap-3">
              <h2
                id="schedule-form-title"
                className="font-semibold text-neutral-100"
              >
                {form.mode === "buat"
                  ? "Buat pekerjaan"
                  : form.mode === "edit"
                    ? "Edit pekerjaan"
                    : "Detail pekerjaan"}
              </h2>
              {lihat && (
                <span
                  className={
                    "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium " +
                    LABEL_STATUS[form.pekerjaan.status ?? "menunggu"].lencana
                  }
                >
                  <span
                    aria-hidden="true"
                    className={
                      "h-1.5 w-1.5 rounded-full " +
                      LABEL_STATUS[form.pekerjaan.status ?? "menunggu"].garis
                    }
                  />
                  {LABEL_STATUS[form.pekerjaan.status ?? "menunggu"].teks}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-neutral-400">
              {lihat
                ? `Dijadwalkan ${formatJadwal(form.pekerjaan)}`
                : "Dijalankan otomatis oleh Vibe-App pada waktunya."}
            </p>
          </header>
          <form
            className="flex grow flex-col gap-3 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              onSimpan();
            }}
          >
            {lihat && hasil && (
              <div
                role="status"
                className={
                  "rounded-xl border px-3 py-2 text-sm " +
                  LABEL_STATUS[form.pekerjaan.status ?? "menunggu"].kotak
                }
              >
                <p className="font-semibold">{hasil.judul}</p>
                <p className="mt-1 opacity-90">{hasil.teks}</p>
                {hasil.rincian && (
                  <p className="mt-2 break-words opacity-80">{hasil.rincian}</p>
                )}
              </div>
            )}
            <label className="block space-y-1 text-sm text-neutral-300">
              Judul pekerjaan
              <input
                autoFocus={!lihat}
                readOnly={lihat}
                required
                value={form.pekerjaan.judul}
                onChange={ubah("judul")}
                className={KOLOM_JADWAL}
                placeholder="Contoh: Buat halaman profil"
              />
            </label>
            <label
              className={
                "flex grow flex-col gap-1 text-sm text-neutral-300 " +
                (lihat ? "min-h-[4.25rem]" : "min-h-[4.5rem]")
              }
            >
              Deskripsi pekerjaan
              <textarea
                readOnly={lihat}
                required
                value={form.pekerjaan.deskripsi}
                onChange={ubah("deskripsi")}
                className={
                  KOLOM_JADWAL +
                  (lihat ? " min-h-[2.75rem]" : " min-h-[3rem]") +
                  " grow resize-none"
                }
                placeholder="Jelaskan apa yang perlu dikerjakan..."
              />
            </label>
            {!(lihat && hasil) && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-sm text-neutral-300">
                  Tanggal
                  <input
                    readOnly={lihat}
                    required
                    type="date"
                    min={lihat ? undefined : hariIni}
                    value={form.pekerjaan.tanggal}
                    onChange={ubah("tanggal")}
                    className={KOLOM_JADWAL}
                  />
                </label>
                <label className="block space-y-1 text-sm text-neutral-300">
                  <span>
                    Waktu
                    {hariIniDipilih && waktuMin && !lewat && (
                      <span className="ml-2 text-xs text-neutral-500">
                        mulai {waktuMin}
                      </span>
                    )}
                  </span>
                  <input
                    readOnly={lihat}
                    required
                    type="time"
                    min={waktuMin}
                    value={form.pekerjaan.waktu}
                    onChange={ubah("waktu")}
                    aria-invalid={lewat || undefined}
                    className={
                      KOLOM_JADWAL +
                      (lewat ? " border-red-500/70 focus:border-red-400" : "")
                    }
                  />
                </label>
              </div>
            )}
            {!(
              lihat &&
              hasil &&
              !form.pekerjaan.model &&
              !form.pekerjaan.effort
            ) && (
              <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
                <label className="block space-y-1 text-sm text-neutral-300">
                  Model
                  <select
                    disabled={lihat}
                    value={modelForm}
                    onChange={ubah("model")}
                    title="Model khusus untuk pekerjaan ini. Tidak mengubah pengaturan Vibe-App."
                    className={
                      KOLOM_JADWAL +
                      " py-1.5 font-mono text-xs disabled:opacity-70"
                    }
                  >
                    {!modelForm && <option value="">Ikuti Vibe-App</option>}
                    {opsiModel.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-sm text-neutral-300">
                  Effort
                  <select
                    disabled={lihat}
                    value={effortForm}
                    onChange={ubah("effort")}
                    title="Tingkat usaha berpikir untuk pekerjaan ini. Tidak mengubah pengaturan Vibe-App."
                    className={
                      KOLOM_JADWAL +
                      " py-1.5 font-mono text-xs disabled:opacity-70"
                    }
                  >
                    {!effortForm && <option value="">Ikuti Vibe-App</option>}
                    {DAFTAR_EFFORT.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {lewat && (
              <p
                role="alert"
                className="rounded-lg border border-red-900/70 bg-red-950/40 px-3 py-2 text-sm text-red-200"
              >
                Waktu tersebut sudah lewat. Pilih tanggal dan jam setelah
                sekarang.
              </p>
            )}
            {galat && !lewat && (
              <p
                role="alert"
                className="rounded-lg border border-red-900/70 bg-red-950/40 px-3 py-2 text-sm text-red-200"
              >
                {galat}
              </p>
            )}
            {(form.mode === "buat"
              ? folderSaatIni
              : form.pekerjaan.projectDir) && (
              <p className="break-all text-xs text-neutral-500">
                Folder proyek:{" "}
                {form.mode === "buat"
                  ? folderSaatIni
                  : form.pekerjaan.projectDir}
              </p>
            )}
            <footer className="flex flex-wrap justify-between gap-2 border-t border-neutral-800 pt-3">
              {form.mode === "buat" ? (
                <button
                  type="button"
                  onClick={kosongkan}
                  className={TOMBOL_SEKUNDER}
                >
                  Hapus isian
                </button>
              ) : form.mode === "edit" ? (
                <button
                  type="button"
                  onClick={() => onHapus(form.pekerjaan.id)}
                  className={TOMBOL_BAHAYA}
                >
                  Hapus pekerjaan
                </button>
              ) : (
                <span />
              )}
              <div className="ml-auto flex gap-2">
                <button
                  type="button"
                  onClick={() => setForm(null)}
                  title={lihat ? undefined : "Esc: keluar tanpa menyimpan"}
                  className={TOMBOL_SEKUNDER}
                >
                  {lihat ? "Tutup" : "Batal"}
                </button>
                {!lihat && (
                  <button
                    type="submit"
                    disabled={lewat}
                    className="rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-neutral-950 transition-colors hover:bg-orange-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-300 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-orange-500"
                  >
                    Simpan
                  </button>
                )}
              </div>
            </footer>
          </form>
        </section>
      )}
    </div>
  );
}

export default function App() {
  const [items, setItems] = useState<Item[]>([]);
  const [input, setInput] = useState("");
  const [sibuk, setSibuk] = useState(false);
  const [izin, setIzin] = useState<Izin | null>(null);
  const [status, setStatus] = useState("");
  const [detik, setDetik] = useState(0);
  const [model, setModel] = useState(
    () => localStorage.getItem("vibe-model") || "Vibe_Code",
  );
  const [effort, setEffort] = useState(
    () => localStorage.getItem("vibe-effort") || "medium",
  );
  const modelRef = useRef(model);
  modelRef.current = model;
  const effortRef = useRef(effort);
  effortRef.current = effort;
  const [daftarModel, setDaftarModel] = useState<string[]>([]);
  const [pilihModel, setPilihModel] = useState<number | null>(null);
  const [idxSaran, setIdxSaran] = useState(0);
  const [daftarSesi, setDaftarSesi] = useState<Sesi[]>([]);
  const [expandedMessages, setExpandedMessages] = useState<Set<number>>(
    new Set(),
  );
  const [pilihSesi, setPilihSesi] = useState<number | null>(null);
  const [editJudulSesi, setEditJudulSesi] = useState<{
    index: number;
    judul: string;
  } | null>(null);
  const [projectPath, setProjectPath] = useState("");
  const [judulSesiAktif, setJudulSesiAktif] = useState("");
  const [, setAplikasiSendiri] = useState(false);
  const [terhubung, setTerhubung] = useState(false);
  const [izinkanSemua, setIzinkanSemua] = useState(
    () => localStorage.getItem("vibe-allow-all") === "true",
  );
  const izinkanSemuaRef = useRef(izinkanSemua);
  izinkanSemuaRef.current = izinkanSemua;
  const [tampilanRouter, setTampilanRouter] = useState(false);
  const [tampilanJadwal, setTampilanJadwal] = useState(false);
  // Sesi pekerjaan terjadwal: izin selalu aktif (terpisah dari tombol di sesi biasa) dan kolom pesan disembunyikan.
  const [sesiJadwal, setSesiJadwal] = useState(false);
  // Riwayat pekerjaan yang sedang dilihat dari daftar jadwal (hanya tampilan; sesi aktif tidak berubah).
  const [lihatRiwayat, setLihatRiwayat] = useState<{
    job: PekerjaanTerjadwal;
    items: Item[];
  } | null>(null);
  // Daftar pekerjaan disimpan dan dijalankan oleh server (file di folder pengguna).
  const [pekerjaanTerjadwal, setPekerjaanTerjadwal] = useState<
    PekerjaanTerjadwal[]
  >([]);
  const [formJadwal, setFormJadwal] = useState<FormJadwal | null>(null);
  const [galatJadwal, setGalatJadwal] = useState<string | null>(null);
  const formAktifRef = useRef(false);
  formAktifRef.current = formJadwal !== null;
  // Jendela yang dibuka otomatis untuk jadwal (?jadwal=1) menampilkan panel "Pekerjaan terjadwal" begitu
  // daftar pertama tiba; ref ini mencegah panel dibuka paksa lagi bila pengguna sudah menutupnya.
  const panelJadwalAwalRef = useRef(false);
  // Layar terbagi: panel kanan berisi jendela jadwal tertanam saat ada pekerjaan jatuh tempo.
  // "sembunyi" hanya menyembunyikan (iframe tetap terpasang) karena menutup iframe menghentikan pekerjaannya.
  const [panelSisip, setPanelSisip] = useState<"tutup" | "buka" | "sembunyi">(
    "tutup",
  );
  const timerTutupPanelRef = useRef<number | undefined>(undefined);
  const layarLebar = useLayarLebar(1200);
  // Penempatan panel pekerjaan terjadwal mengikuti ukuran jendela, tetapi elemennya sama di semua mode sehingga
  // mengubah ukuran jendela tidak memutus pekerjaan yang sedang berjalan:
  //   kanan   : jendela lebar, panel di sebelah kanan chat
  //   bawah   : jendela sempit tapi cukup tinggi (mis. dibagi dua dengan editor), panel di bawah chat
  //   ringkas : jendela sangat kecil, panel tersembunyi dan dibuka lewat tombol kecil (menutupi jendela)
  const ukuranJendela = useUkuranJendela();
  const modePanel: "kanan" | "bawah" | "ringkas" =
    ukuranJendela.lebar >= 1200
      ? "kanan"
      : ukuranJendela.tinggi >= 640 && ukuranJendela.lebar >= 360
        ? "bawah"
        : "ringkas";
  const modePanelRef = useRef(modePanel);
  useEffect(() => {
    modePanelRef.current = modePanel;
  }, [modePanel]);
  const layarLebarRef = useRef(layarLebar);
  layarLebarRef.current = layarLebar;
  const jadwalTerpasang = useTertunda(tampilanJadwal, 320);
  const simpanFormJadwal = () => {
    if (!formJadwal || formJadwal.mode === "lihat") {
      setFormJadwal(null);
      return;
    }
    const p = {
      ...formJadwal.pekerjaan,
      judul: formJadwal.pekerjaan.judul.trim(),
      deskripsi: formJadwal.pekerjaan.deskripsi.trim(),
    };
    if (!p.judul || !p.deskripsi || !p.tanggal || !p.waktu) return;
    if (sudahLewat(p.tanggal, p.waktu, new Date())) return;
    if (!terhubung) {
      setGalatJadwal(
        "Belum tersambung ke server Vibe-App. Coba lagi sebentar.",
      );
      return;
    }
    setGalatJadwal(null);
    // Formulir ditutup setelah server membalas (lihat command_result "jadwal_simpan").
    kirimWs({
      type: "command",
      command: "jadwal_simpan",
      arg: {
        id: p.id,
        judul: p.judul,
        deskripsi: p.deskripsi,
        tanggal: p.tanggal,
        waktu: p.waktu,
        model: p.model ?? "",
        effort: p.effort ?? "",
      },
    });
  };
  const lihatRiwayatJadwal = (id: string) => {
    setGalatJadwal(null);
    kirimWs({ type: "command", command: "jadwal_riwayat", arg: id });
  };
  // Tombol di bilah bawah: tutup riwayat yang dilihat, atau keluar dari sesi jadwal ke sesi biasa terakhir.
  const keluarSesiJadwal = () => {
    if (lihatRiwayat) setLihatRiwayat(null);
    else if (sesiJadwal)
      kirimWs({ type: "command", command: "session_terakhir" });
  };
  const hapusJadwal = (id: string) => {
    setGalatJadwal(null);
    kirimWs({ type: "command", command: "jadwal_hapus", arg: id });
    setFormJadwal((f) => (f && f.pekerjaan.id === id ? null : f));
  };
  const tutupJadwal = () => {
    setTampilanJadwal(false);
    setFormJadwal(null);
    setGalatJadwal(null);
    setLihatRiwayat(null); // riwayat pekerjaan di chat ikut tertutup: kembali ke percakapan utama
  };
  // Pengguna yang memilih mengurangi gerakan langsung melewati animasi pembuka.
  const [animasiAwalSelesai, setAnimasiAwalSelesai] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [lampiran, setLampiran] = useState<Lampiran[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [viewerGambar, setViewerGambar] = useState<{
    url: string;
    nama: string;
  } | null>(null);

  // Esc keluar dari tampilan jadwal, termasuk saat formulir sedang diisi (isian yang belum disimpan dibuang).
  // Bila riwayat sebuah pekerjaan sedang tampil di chat (tombol Lihat), Esc juga menutupnya sehingga chat kembali
  // ke percakapan utama; ini berlaku pula saat panelnya sudah tertutup (mis. layar sempit).
  // Jika ada lapisan lain yang lebih atas (menu, pemilih sesi/model, pratinjau gambar), Esc menutup itu lebih dulu.
  useEffect(() => {
    if (!tampilanJadwal && !lihatRiwayat) return;
    const saatTekan = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (
        editJudulSesi !== null ||
        pilihSesi !== null ||
        pilihModel !== null ||
        viewerGambar !== null
      )
        return;
      e.preventDefault();
      setTampilanJadwal(false);
      setFormJadwal(null);
      setGalatJadwal(null);
      setLihatRiwayat(null);
    };
    window.addEventListener("keydown", saatTekan);
    return () => window.removeEventListener("keydown", saatTekan);
  }, [
    tampilanJadwal,
    lihatRiwayat,
    editJudulSesi,
    pilihSesi,
    pilihModel,
    viewerGambar,
  ]);
  const izinkanSelaluRef = useRef<Set<string>>(new Set());
  const ws = useRef<WebSocket | null>(null);
  const bawah = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const mainRef = useRef<HTMLElement>(null);
  const dekatBawah = useRef(true);
  const mulaiResponsRef = useRef(0);

  const info = useCallback(
    (teks: string) => setItems((p) => [...p, { k: "info", teks }]),
    [],
  );

  const kirimWs = useCallback((obj: unknown) => {
    if (ws.current?.readyState === WebSocket.OPEN)
      ws.current.send(JSON.stringify(obj));
  }, []);

  // Server perlu tahu jendela biasa mana yang sedang dipakai agar panel pekerjaan muncul di sana.
  useEffect(() => {
    if (
      MODE_SISIP ||
      new URLSearchParams(location.search).get("jadwal") === "1"
    )
      return;
    const lapor = () => kirimWs({ type: "fokus" });
    window.addEventListener("focus", lapor);
    if (terhubung && document.hasFocus()) lapor();
    return () => window.removeEventListener("focus", lapor);
  }, [kirimWs, terhubung]);

  const gantiModel = useCallback(
    (nama: string) => {
      setModel(nama);
      localStorage.setItem("vibe-model", nama);
      info(`Model diganti ke: ${nama}`);
    },
    [info],
  );

  const gantiEffort = useCallback(
    (nilai: string) => {
      setEffort(nilai);
      localStorage.setItem("vibe-effort", nilai);
      info(`Effort diganti ke: ${nilai}`);
    },
    [info],
  );

  const segarkanDaftarModel = useCallback(
    () => kirimWs({ type: "command", command: "model_list" }),
    [kirimWs],
  );

  useEffect(() => {
    window.addEventListener("focus", segarkanDaftarModel);
    return () => window.removeEventListener("focus", segarkanDaftarModel);
  }, [segarkanDaftarModel]);

  useEffect(() => {
    let tutup = false;
    let timer: number | undefined;

    // ?proyek=... dari `vibe-app` menentukan proyek jendela baru; ?jadwal=1 menandai jendela
    // otomatis agar pekerjaan terjadwal tidak mengambil alih jendela yang sedang dipakai pengguna.
    const jendelaOtomatisJadwal =
      new URLSearchParams(location.search).get("jadwal") === "1";
    try {
      const diminta = new URLSearchParams(location.search).get("proyek");
      if (diminta) {
        sessionStorage.setItem("vibe-proyek", diminta);
        history.replaceState(
          null,
          "",
          `${location.pathname}${jendelaOtomatisJadwal ? "?jadwal=1" : ""}`,
        );
      }
    } catch {
      /* abaikan */
    }

    function sambung() {
      // Proyek jendela ini: diingat per jendela (sessionStorage) agar sambung ulang otomatis tidak kembali ke proyek bawaan.
      let proyekJendela = "";
      try {
        proyekJendela = sessionStorage.getItem("vibe-proyek") || "";
      } catch {
        /* sessionStorage tidak tersedia */
      }
      const parameterJendela = new URLSearchParams();
      if (jendelaOtomatisJadwal) parameterJendela.set("jadwal", "1");
      if (MODE_SISIP) parameterJendela.set("sisip", "1");
      if (proyekJendela) parameterJendela.set("proyek", proyekJendela);
      const queryJendela = parameterJendela.toString();
      const s = new WebSocket(
        `ws://${location.host}/ws${queryJendela ? `?${queryJendela}` : ""}`,
      );
      ws.current = s;
      s.onopen = () => {
        setTerhubung(true);
      };
      s.onerror = () => {
        setTerhubung(false);
      };
      s.onclose = () => {
        setTerhubung(false);
        setSibuk(false);
        setIzin(null);
        if (!tutup) timer = window.setTimeout(sambung, 1500);
      };
      s.onmessage = (e) => {
        const m = JSON.parse(e.data as string);

        if (m.type === "init") {
          setProjectPath(m.project);
          try {
            if (m.project) sessionStorage.setItem("vibe-proyek", m.project);
          } catch {
            /* abaikan */
          }
          setDaftarModel(m.models ?? []);
          setAplikasiSendiri(!!m.aplikasiSendiri);
          // Izinkan Semua disimpan di server agar sama di semua jendela (alamat/profil browser berbeda tidak berbagi localStorage).
          if (typeof m.izinkanSemua === "boolean") {
            setIzinkanSemua(m.izinkanSemua);
            izinkanSemuaRef.current = m.izinkanSemua;
            localStorage.setItem("vibe-allow-all", String(m.izinkanSemua));
          } else if (izinkanSemuaRef.current) {
            kirimWs({ type: "pengaturan", izinkanSemua: true });
          }
          setModel((lama) =>
            m.models?.length && !m.models.includes(lama) ? m.models[0] : lama,
          );
        }
        if (m.type === "models") {
          setDaftarModel(m.models ?? []);
          if (m.buka && m.models?.length) setPilihModel(0);
        }
        if (m.type === "riwayat") {
          // Dikirim server saat tersambung, ganti proyek, atau melanjutkan sesi.
          const dipulihkan = pulihkan(m.items ?? []);
          setSesiJadwal(!!m.sesiJadwal);
          setLihatRiwayat(null);
          setItems(
            m.pesan
              ? [...dipulihkan, { k: "info", teks: m.pesan }]
              : dipulihkan,
          );
          setStatus("");
          // Set judul sesi aktif dari server (termasuk string kosong)
          if (m.judulSesi !== undefined) setJudulSesiAktif(m.judulSesi);
        }
        if (m.type === "text") {
          setStatus("");
          setItems((p) => {
            const akhir = p[p.length - 1];
            if (akhir?.k === "ai")
              return [
                ...p.slice(0, -1),
                { ...akhir, teks: akhir.teks + m.text, durasiDetik: undefined },
              ];
            return [...p, { k: "ai", teks: m.text }];
          });
        }
        if (m.type === "status") setStatus(m.label);
        if (m.type === "tool") {
          setStatus("");
          const r = ringkasAlat(m.nama, m.input);
          setItems((p) => [
            ...p,
            {
              k: "alat",
              id: m.id,
              nama: m.nama,
              input: m.input,
              ...r,
              selesai: false,
              galat: false,
            },
          ]);
        }
        if (m.type === "tool_result") {
          setItems((p) =>
            p.map((x) =>
              x.k === "alat" && x.id === m.id
                ? { ...x, selesai: true, galat: !!m.galat }
                : x,
            ),
          );
        }
        if (m.type === "izin") {
          if (izinkanSemuaRef.current || izinkanSelaluRef.current.has(m.alat)) {
            kirimWs({ type: "izin", id: m.id, izinkan: true });
          } else {
            setIzin({ id: m.id, alat: m.alat, input: m.input });
          }
        }
        if (m.type === "done") {
          const durasiDetik = Math.floor(
            (Date.now() - mulaiResponsRef.current) / 1000,
          );
          setDetik(durasiDetik);
          setItems((p) => {
            const terakhir = p[p.length - 1];
            if (terakhir?.k !== "ai") return p;
            return [...p.slice(0, -1), { ...terakhir, durasiDetik }];
          });
          setSibuk(false);
          setStatus("");
          setIzin(null);
          mulaiResponsRef.current = 0;
        }
        if (m.type === "error") {
          setItems((p) => [
            ...p,
            { k: "error", teks: String(m.message ?? "Terjadi kesalahan.") },
          ]);
          setSibuk(false);
          setStatus("");
          setIzin(null);
          mulaiResponsRef.current = 0;
        }
        if (m.type === "jadwal_daftar") {
          setPekerjaanTerjadwal(m.jobs ?? []);
          if (
            jendelaOtomatisJadwal &&
            !MODE_SISIP &&
            !panelJadwalAwalRef.current
          ) {
            panelJadwalAwalRef.current = true;
            setTampilanJadwal(true);
          }
        }
        if (m.type === "latar" && m.pesan) info(m.pesan);
        if (m.type === "jadwal_panel_buka") {
          // Jendela biasa yang sedang terlihat membuka panel sesuai ukurannya; di jendela sangat kecil panel
          // tersembunyi (tombol kecil) agar tidak menutupi pekerjaan pengguna. Jendela Edge baru dibuka server
          // hanya bila tidak ada jendela Vibe-App yang terlihat.
          if (
            !jendelaOtomatisJadwal &&
            document.visibilityState === "visible"
          ) {
            window.clearTimeout(timerTutupPanelRef.current);
            setPanelSisip((p) =>
              p === "tutup"
                ? modePanelRef.current === "ringkas"
                  ? "sembunyi"
                  : "buka"
                : p,
            );
            setTampilanJadwal(false); // daftar jadwal dilipat agar tidak berebut ruang dengan panel pekerjaan
          }
        }
        if (m.type === "jadwal_panel_tutup" && !jendelaOtomatisJadwal) {
          // Beri waktu melihat hasil, lalu panel dilipat sendiri.
          window.clearTimeout(timerTutupPanelRef.current);
          timerTutupPanelRef.current = window.setTimeout(
            () => setPanelSisip("tutup"),
            8000,
          );
        }
        if (m.type === "jadwal_mulai") {
          // Pekerjaan jatuh tempo: ambil. Server menolak bila jendela ini sedang sibuk dan menawarkan lagi nanti.
          kirimWs({
            type: "jadwal_jalan",
            id: m.job?.id,
            projectDir: m.job?.projectDir,
            model: modelRef.current,
            effort: effortRef.current,
          });
        }
        if (m.type === "jadwal_dimulai") {
          setSesiJadwal(true);
          setLihatRiwayat(null);
          mulaiResponsRef.current = Date.now();
          setDetik(0);
          setSibuk(true);
          dekatBawah.current = true;
          // Jendela jadwal otomatis menampilkan panel "Pekerjaan terjadwal" (di layar lebar chat tetap terlihat
          // di sebelahnya; di layar sempit tekan Tutup/Esc untuk melihat chat). Jendela biasa tetap menampilkan chat
          // agar jalannya pekerjaan terlihat, kecuali pengguna sedang mengisi formulir.
          if (jendelaOtomatisJadwal && !MODE_SISIP) setTampilanJadwal(true);
          else if (!formAktifRef.current) setTampilanJadwal(false);
        }
        if (m.type === "jadwal_selesai") {
          const hasil = m.status === "selesai" ? "selesai" : "gagal";
          info(
            `Pekerjaan terjadwal "${m.judul}" ${hasil}.` +
              (m.catatan && hasil === "gagal" ? `\n${m.catatan}` : ""),
          );
          if (m.tutupJendela)
            info(
              "Jendela ini dibuka otomatis untuk pekerjaan terjadwal dan akan ditutup oleh Vibe-App sebentar lagi. Proses latar belakang tetap berjalan.",
            );
        }
        if (m.type === "session_title") {
          // Update judul sesi aktif
          if (m.judul) setJudulSesiAktif(m.judul);
        }
        if (m.type === "command_result") {
          const d = m.data;
          if (m.command === "memory_info")
            info(
              d.ada
                ? `CLAUDE.md: ${d.baris} baris, ${d.kb} KB (dibaca otomatis oleh asisten)\n${d.path}`
                : `Belum ada CLAUDE.md di folder ini.\nBuat file itu untuk menyimpan ingatan proyek: teknologi yang dipakai, aturan, dan keputusan penting.`,
            );
          if (m.command === "jadwal_simpan") {
            if (d.ok) {
              setFormJadwal(null);
              setGalatJadwal(null);
              // Peringatan lunak: jadwal tetap tersimpan, hanya memberi tahu bahwa pekerjaan akan menunggu giliran.
              if (d.peringatan) info(d.peringatan);
            } else setGalatJadwal(d.galat ?? "Gagal menyimpan jadwal.");
          }
          if (m.command === "jadwal_riwayat") {
            if (d.ok) {
              setLihatRiwayat({
                job: d.job,
                items: pulihkan(d.items ?? []),
              });
              dekatBawah.current = false;
              // Layar sempit: panel menutupi chat, jadi ditutup agar riwayat terlihat.
              if (!layarLebarRef.current) setTampilanJadwal(false);
            } else setGalatJadwal(d.galat ?? "Gagal membuka riwayat.");
          }
          if (m.command === "jadwal_hapus" && !d.ok)
            setGalatJadwal(d.galat ?? "Gagal menghapus jadwal.");
          if (m.command === "project_current") info(`Folder proyek: ${d.path}`);
          if (m.command === "tools_list") {
            const daftar = (d.tools ?? [])
              .map(
                (alat: { name: string; description: string }) =>
                  `• ${alat.name} — ${alat.description}`,
              )
              .join("\n");
            info(
              `Tool yang tersedia di Vibe-App:\n${daftar}\n\n${d.note ?? ""}`,
            );
          }
          if (m.command === "project_change") {
            if (d.success) {
              setProjectPath(d.path);
              setAplikasiSendiri(!!d.aplikasiSendiri);
              // Pekerjaan terjadwal hanya menampilkan proyeknya sementara; proyek jendela tidak berubah.
              if (!d.jadwal) {
                try {
                  sessionStorage.setItem("vibe-proyek", d.path);
                } catch {
                  /* abaikan */
                }
              }
            } else
              info(
                d.sibuk
                  ? "Tunggu asisten selesai dulu."
                  : "Gagal: folder tidak ditemukan.",
              );
          }
          if (m.command === "session_list") {
            if (d.daftar.length === 0)
              info("Belum ada sesi tersimpan di folder ini.");
            else {
              setDaftarSesi(d.daftar);
              setPilihSesi(
                Math.max(
                  0,
                  d.daftar.findIndex((s: Sesi) => s.id === d.aktif),
                ),
              );
            }
          }
          if (m.command === "session_resume" && !d.success)
            info(
              d.sibuk
                ? "Tunggu asisten selesai dulu."
                : "Sesi tidak ditemukan.",
            );
        }
      };
    }

    sambung();
    return () => {
      tutup = true;
      window.clearTimeout(timer);
      ws.current?.close();
    };
  }, [info, kirimWs]);

  useEffect(() => {
    if (!sibuk) return;
    const t = setInterval(
      () => setDetik(Math.floor((Date.now() - mulaiResponsRef.current) / 1000)),
      1000,
    );
    return () => clearInterval(t);
  }, [sibuk]);

  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!tampilanRouter && el) {
      el.scrollTop = el.scrollHeight;
      dekatBawah.current = true;
    }
  }, [tampilanRouter]);

  useEffect(() => {
    const el = mainRef.current;
    if (el && dekatBawah.current) el.scrollTop = el.scrollHeight;
  }, [items, izin, status, sibuk]);

  useEffect(() => {
    if (!sibuk) inputRef.current?.focus();
  }, [sibuk]);

  // Kolom input melebar ke atas mengikuti isi, sampai batas sekitar 10 baris, lalu bisa digulir.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, MAKS_TINGGI_INPUT) + "px";
  }, [input]);

  const itemsTampil = lihatRiwayat ? lihatRiwayat.items : items;
  const terakhir = items[items.length - 1];
  let label = "";
  if (sibuk) {
    if (izin) label = "Menunggu izin Anda";
    else if (terakhir?.k === "alat" && !terakhir.selesai)
      label = terakhir.ringkas;
    else if (status) label = status;
    else if (terakhir?.k === "ai") label = "Menulis jawaban";
    else label = KATA[Math.floor(detik / 2) % KATA.length];
  }

  const saran =
    input.startsWith("/") && !input.includes(" ")
      ? PERINTAH.filter((p) => p.nama.startsWith(input.toLowerCase()))
      : [];

  function perintah(teks: string) {
    const [nama, ...sisa] = teks.trim().split(/\s+/);
    const arg = sisa.join(" ");
    switch (nama.toLowerCase()) {
      case "/new":
      case "/clear":
        setItems([]);
        izinkanSelaluRef.current.clear(); // Reset permission cache ref
        kirimWs({ type: "reset" });
        break;
      case "/resume":
        kirimWs({ type: "command", command: "session_list" });
        break;
      case "/jadwalkan":
        setTampilanJadwal(true);
        setFormJadwal(null);
        break;
      case "/model":
        if (arg) gantiModel(arg);
        else kirimWs({ type: "command", command: "model_list", arg: "buka" });
        break;
      case "/effort":
        if (DAFTAR_EFFORT.includes(arg)) gantiEffort(arg);
        else
          info(
            `Effort saat ini: ${effort}\nPilihan: ${DAFTAR_EFFORT.join(", ")}`,
          );
        break;
      case "/project":
        kirimWs(
          arg
            ? { type: "command", command: "project_change", arg }
            : { type: "command", command: "project_current" },
        );
        break;
      case "/memory":
        kirimWs({ type: "command", command: "memory_info" });
        break;
      case "/tools":
        info(
          "Tool yang tersedia di Vibe-App:\n" +
            "• Read — Membaca isi file proyek.\n" +
            "• Glob — Mencari file berdasarkan pola nama.\n" +
            "• Grep — Mencari teks di dalam file proyek.\n\n" +
            "Tool untuk mengubah file atau menjalankan perintah tidak diaktifkan.",
        );
        break;
      case "/9router":
        setTampilanRouter(true);
        break;
      case "/help":
        info(PERINTAH.map((p) => `${p.nama}  -  ${p.ket}`).join("\n"));
        break;
      default:
        info(
          `Perintah tidak dikenal: ${nama}. Ketik /help untuk daftar perintah.`,
        );
    }
  }

  function mulaiMengukurRespons() {
    mulaiResponsRef.current = Date.now();
    setDetik(0);
    setSibuk(true);
  }

  function kirim() {
    const teks = input.trim();
    if ((!teks && lampiran.length === 0) || sibuk) return;
    setInput("");
    dekatBawah.current = true;
    if (teks.startsWith("/") && lampiran.length === 0) {
      perintah(teks);
      return;
    }
    // Kirim full attachment objects (with url) to preserve thumbnails in history
    const lampiranUntukHistory = lampiran.map((l) => ({
      nama: l.nama,
      tipe: l.tipe,
      url: l.pratinjau, // Use data URL for pending/preview, will be replaced by server URL on response
    }));
    setItems((p) => [
      ...p,
      { k: "saya", teks, lampiran: lampiranUntukHistory },
    ]);
    kirimWs({
      prompt: teks,
      model,
      effort,
      lampiran: lampiran.map(({ nama, tipe, data }) => ({ nama, tipe, data })),
    });
    setLampiran([]);
    setStatus("");
    mulaiMengukurRespons();
  }

  async function tambahBerkas(files: File[]) {
    const lolos: File[] = [];
    for (const f of files) {
      if (f.size > MAKS_BYTE)
        info(`"${f.name}" dilewati: ukuran lebih dari 10 MB.`);
      else lolos.push(f);
    }
    const sisa = MAKS_LAMPIRAN - lampiran.length;
    if (lolos.length > sisa)
      info(`Maksimal ${MAKS_LAMPIRAN} lampiran per pesan.`);
    const baru = await Promise.all(
      lolos.slice(0, Math.max(0, sisa)).map(bacaBerkas),
    );
    setLampiran((p) => [...p, ...baru]);
  }

  function berhenti() {
    kirimWs({ type: "stop" });
  }

  function kirimUlang(idx: number, teksBaru: string) {
    if (sibuk) return;
    const asli = items[idx];
    if (!asli || asli.k !== "saya") return;
    setItems((prev) => [...prev.slice(0, idx), { k: "saya", teks: teksBaru }]);
    kirimWs({ prompt: teksBaru, model, effort });
    setStatus("");
    mulaiMengukurRespons();
  }

  function regenerateFromIndex(userMsgIndex: number) {
    if (sibuk) return;
    let targetIndex = userMsgIndex;
    while (targetIndex >= 0 && items[targetIndex]?.k !== "saya") {
      targetIndex--;
    }
    if (targetIndex < 0) return;

    const userMsg = items[targetIndex];
    if (!userMsg || userMsg.k !== "saya") return;

    setItems((prev) => prev.slice(0, targetIndex + 1));

    kirimWs({
      prompt: userMsg.teks,
      model,
      effort,
      lampiran: (userMsg.lampiran || []).map((n) => ({
        nama: n,
        tipe: "",
        data: "",
      })),
    });
    setStatus("");
    mulaiMengukurRespons();
  }

  const kirimUlangRef = useRef(kirimUlang);
  const regenerateRef = useRef(regenerateFromIndex);

  useLayoutEffect(() => {
    kirimUlangRef.current = kirimUlang;
    regenerateRef.current = regenerateFromIndex;
  });

  const onEditStabil = useCallback(
    (i: number, t: string) => kirimUlangRef.current(i, t),
    [],
  );
  const onRegenerateStabil = useCallback(
    (i: number) => regenerateRef.current(i),
    [],
  );
  const onToggleStabil = useCallback((i: number) => {
    setExpandedMessages((prev) => {
      const s = new Set(prev);
      if (s.has(i)) s.delete(i);
      else s.add(i);
      return s;
    });
  }, []);

  function jawabIzin(izinkan: boolean, selalu: boolean = false) {
    if (!izin) return;
    kirimWs({ type: "izin", id: izin.id, izinkan });

    // Jika "Izinkan Selalu", tambahkan ke cache
    if (izinkan && selalu) {
      izinkanSelaluRef.current.add(izin.alat);
      info(`Izin untuk "${izin.alat}" akan diberikan otomatis di session ini.`);
    }

    setIzin(null);
  }

  // Penanganan umum untuk daftar yang bisa dipilih dengan panah.
  const commandDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const selected = commandDropdownRef.current?.querySelector<HTMLElement>(
      `[data-command-index="${idxSaran}"]`,
    );
    selected?.scrollIntoView({ block: "nearest" });
  }, [idxSaran, saran.length]);

  function navigasi(
    e: KeyboardEvent<HTMLTextAreaElement>,
    n: number,
    idx: number,
    setIdx: (i: number) => void,
    pilih: (i: number) => void,
    tutup: () => void,
  ): boolean {
    if (n === 0) return false;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIdx((idx + 1) % n);
      return true;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setIdx((idx - 1 + n) % n);
      return true;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      pilih(idx);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      tutup();
      return true;
    }
    return false;
  }

  function tekan(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (editJudulSesi !== null) {
      // Edit mode ditangani oleh onKeyDown di input, biarkan default
      return;
    }
    if (pilihSesi !== null) {
      // Tombol E untuk edit judul
      if (e.key === "e" || e.key === "E") {
        e.preventDefault();
        setEditJudulSesi({
          index: pilihSesi,
          judul: daftarSesi[pilihSesi].judul,
        });
        return;
      }
      if (
        navigasi(
          e,
          daftarSesi.length,
          pilihSesi,
          setPilihSesi,
          (i) => {
            kirimWs({
              type: "command",
              command: "session_resume",
              arg: { id: daftarSesi[i].id },
            });
            setPilihSesi(null);
          },
          () => setPilihSesi(null),
        )
      )
        return;
    }

    if (
      pilihModel !== null &&
      navigasi(
        e,
        daftarModel.length,
        pilihModel,
        setPilihModel,
        (i) => {
          gantiModel(daftarModel[i]);
          setPilihModel(null);
        },
        () => setPilihModel(null),
      )
    )
      return;

    if (saran.length > 0) {
      if (e.key === "Tab") {
        e.preventDefault();
        setInput(saran[Math.min(idxSaran, saran.length - 1)].nama + " ");
        return;
      }
      if (
        navigasi(
          e,
          saran.length,
          idxSaran,
          setIdxSaran,
          (i) => {
            setInput("");
            perintah(saran[i].nama);
          },
          () => setInput(""),
        )
      )
        return;
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      kirim();
    }
  }
  return (
    <div
      className="flex h-full flex-col bg-neutral-900 text-[15px] leading-relaxed text-neutral-100"
      style={{
        fontFamily: '"Segoe UI Variable", "Segoe UI", system-ui, sans-serif',
      }}
    >
      <header
        className={
          "app-header border-b border-neutral-800 px-3 py-2 sm:px-4 sm:py-2.5" +
          (MODE_SISIP ? " hidden" : "")
        }
      >
        {/* Layar lebar: brand, direktori, sesi, kontrol dalam satu baris. Layar sempit: info pindah ke baris kedua. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-w-0 max-w-full flex-1 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (sesiJadwal) {
                  info(
                    "Sesi pekerjaan terjadwal selalu mengizinkan semua tindakan. Pengaturan Izinkan Semua di sesi biasa tidak berubah.",
                  );
                  return;
                }
                const aktif = !izinkanSemua;
                setIzinkanSemua(aktif);
                izinkanSemuaRef.current = aktif;
                localStorage.setItem("vibe-allow-all", String(aktif));
                kirimWs({ type: "pengaturan", izinkanSemua: aktif });
                info(
                  aktif
                    ? "Mode Izinkan Semua aktif. Semua permintaan izin alat akan disetujui otomatis."
                    : "Mode Izinkan Semua nonaktif. Permintaan izin alat akan ditanyakan lagi.",
                );
              }}
              aria-pressed={izinkanSemua || sesiJadwal}
              title={
                sesiJadwal
                  ? "Sesi pekerjaan terjadwal selalu mengizinkan semua tindakan"
                  : izinkanSemua
                    ? "Izinkan Semua aktif — klik untuk menonaktifkan"
                    : "Klik untuk mengizinkan semua tindakan alat tanpa konfirmasi"
              }
              className={
                "app-permission-toggle relative isolate flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold tracking-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 sm:text-base " +
                (izinkanSemua || sesiJadwal
                  ? "text-orange-200 hover:bg-orange-500/10"
                  : "text-neutral-100 hover:bg-neutral-800")
              }
            >
              <BorderIzin aktif={izinkanSemua || sesiJadwal} />
              <RobotPixel ukuran={26} sibuk={sibuk} />
              Claude Code
            </button>
            <div
              className="hidden min-w-0 flex-1 items-center gap-1.5 overflow-hidden font-mono text-xs md:flex"
              title={`${projectPath} — ${judulSesiAktif || "Belum ada sesi aktif"}`}
            >
              <span className="min-w-0 truncate rounded-md bg-neutral-700/40 px-2 py-1 text-neutral-400">
                {projectPath}
              </span>
              <span className="shrink-0 text-neutral-600">—</span>
              <span className="min-w-0 truncate rounded-md bg-neutral-700/40 px-2 py-1 text-neutral-400">
                {judulSesiAktif || "Belum ada sesi aktif"}
              </span>
            </div>
          </div>

          {/* Kontrol tetap di kanan, wrap hanya jika benar-benar tidak muat. */}
          <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
            {/* Nav: Vibe-App / 9Router */}
            <div className="app-nav flex shrink-0 items-center gap-1 rounded-lg border border-neutral-700 bg-neutral-800 p-1">
              <button
                type="button"
                onClick={() => setTampilanRouter(false)}
                aria-pressed={!tampilanRouter}
                className={
                  "rounded-md px-2 py-1 text-xs transition-colors " +
                  (!tampilanRouter
                    ? "bg-neutral-600 text-white"
                    : "text-neutral-400 hover:text-white")
                }
              >
                Vibe-App
              </button>
              <button
                type="button"
                onClick={() => setTampilanRouter(true)}
                aria-pressed={tampilanRouter}
                className={
                  "rounded-md px-2 py-1 text-xs transition-colors " +
                  (tampilanRouter
                    ? "bg-neutral-600 text-white"
                    : "text-neutral-400 hover:text-white")
                }
              >
                9Router
              </button>
            </div>
            <div className="flex items-center gap-1">
              <div className="relative">
                <select
                  value={model}
                  onMouseDown={segarkanDaftarModel}
                  onChange={(e) => gantiModel(e.target.value)}
                  className="appearance-none rounded-lg bg-neutral-800 pl-2 pr-6 py-1.5 font-mono text-xs text-neutral-300 outline-none hover:bg-neutral-700 border border-neutral-700 hover:border-neutral-600 cursor-pointer transition-colors"
                >
                  {(daftarModel.includes(model)
                    ? daftarModel
                    : [model, ...daftarModel]
                  ).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
                <span className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 text-xs text-neutral-400">
                  ▼
                </span>
              </div>
              <button
                onClick={segarkanDaftarModel}
                title="Muat ulang daftar model dari 9Router"
                className="rounded-md p-1 text-neutral-400 transition-colors hover:bg-neutral-800 hover:text-neutral-200"
              >
                <IkonUlang />
              </button>
            </div>
            <div className="relative" title="Tingkat usaha berpikir model">
              <select
                value={effort}
                onChange={(e) => gantiEffort(e.target.value)}
                className="appearance-none rounded-lg bg-neutral-800 pl-2 pr-6 py-1.5 font-mono text-xs text-neutral-300 outline-none hover:bg-neutral-700 border border-neutral-700 hover:border-neutral-600 cursor-pointer transition-colors"
              >
                {DAFTAR_EFFORT.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
              <span className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 text-xs text-neutral-400">
                ▼
              </span>
            </div>

            <span
              className={
                "h-2 w-2 shrink-0 rounded-full " +
                (terhubung ? "bg-green-500" : "bg-red-500")
              }
              title={terhubung ? "Terhubung" : "Terputus"}
            />
          </div>
        </div>

        {/* Layar sempit: direktori dan sesi di bawah tombol Claude Code. */}
        <div
          className="mt-2 flex min-w-0 items-center gap-1.5 overflow-hidden font-mono text-xs md:hidden"
          title={`${projectPath} — ${judulSesiAktif || "Belum ada sesi aktif"}`}
        >
          <span className="min-w-0 truncate rounded-md bg-neutral-700/40 px-2 py-1 text-neutral-400">
            {projectPath}
          </span>
          <span className="shrink-0 text-neutral-600">—</span>
          <span className="min-w-0 truncate rounded-md bg-neutral-700/40 px-2 py-1 text-neutral-400">
            {judulSesiAktif || "Belum ada sesi aktif"}
          </span>
        </div>
      </header>

      {!terhubung && !tampilanRouter && !tampilanJadwal && (
        <div className="bg-red-950 px-4 py-1.5 text-sm text-red-200">
          Terputus dari server, mencoba menyambung kembali...
        </div>
      )}

      <div
        className={
          "flex min-h-0 min-w-0 flex-1" +
          (panelSisip === "buka" && modePanel === "bawah" ? " flex-col" : "")
        }
      >
        {tampilanRouter ? (
          <iframe
            title="Dashboard 9Router"
            src="http://localhost:20128/dashboard"
            className="h-full min-h-0 w-full flex-1 border-0 bg-white"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">
              <main
                ref={mainRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  dekatBawah.current =
                    el.scrollHeight - el.scrollTop - el.clientHeight < 120;
                }}
                className={
                  "scroll-tipis relative min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-6 transition-colors " +
                  (tampilanJadwal && !layarLebar ? "hidden " : "") +
                  (dragOver ? "bg-neutral-800" : "")
                }
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragOver(true);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget === e.target) setDragOver(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragOver(false);
                  const files = Array.from(e.dataTransfer.files);
                  if (files.length > 0) tambahBerkas(files);
                }}
              >
                <div className="mx-auto w-full max-w-3xl space-y-4">
                  {!terhubung || !animasiAwalSelesai ? (
                    <LoadingAnimasi
                      terhubung={terhubung}
                      onSelesai={() => setAnimasiAwalSelesai(true)}
                    />
                  ) : itemsTampil.length === 0 ? (
                    <div className="pt-16 text-center text-neutral-500">
                      Tanyakan sesuatu tentang proyek Anda, atau ketik / untuk
                      melihat perintah.
                    </div>
                  ) : null}
                  <DaftarItem
                    items={itemsTampil}
                    expanded={expandedMessages}
                    onToggle={onToggleStabil}
                    onEdit={onEditStabil}
                    onRegenerate={onRegenerateStabil}
                    setViewerGambar={setViewerGambar}
                  />

                  {izin && (
                    <section
                      aria-labelledby="permission-title"
                      className="overflow-hidden rounded-2xl border border-amber-500/70 bg-neutral-900 shadow-lg shadow-black/20"
                    >
                      <header className="flex items-start gap-3 border-b border-neutral-700/70 bg-amber-500/[0.07] px-4 py-3 sm:px-5">
                        <span
                          aria-hidden="true"
                          className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-amber-400/15 text-amber-300"
                        >
                          <svg
                            viewBox="0 0 24 24"
                            className="h-4 w-4"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="M12 9v4m0 4h.01M10.3 3.9 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3l-7.5-13.1a2 2 0 0 0-3.4 0Z" />
                          </svg>
                        </span>
                        <div className="min-w-0 flex-1">
                          <h2
                            id="permission-title"
                            className="font-semibold leading-6 text-amber-200"
                          >
                            Claude solicita permiso
                          </h2>
                          <p className="text-sm text-neutral-400">
                            Revisa la acción de{" "}
                            <span className="font-medium text-neutral-200">
                              {izin.alat}
                            </span>{" "}
                            antes de continuar.
                          </p>
                        </div>
                      </header>
                      <div className="space-y-3 px-4 py-4 sm:px-5">
                        {str(izin.input.file_path) && (
                          <div className="break-all rounded-lg border border-neutral-700/70 bg-neutral-950/60 px-3 py-2 font-mono text-xs leading-5 text-neutral-300">
                            {str(izin.input.file_path)}
                          </div>
                        )}
                        <IsiAlat nama={izin.alat} input={izin.input} />
                        <div className="flex flex-wrap items-center gap-2 border-t border-neutral-800 pt-3">
                          <button
                            onClick={() => jawabIzin(true)}
                            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-neutral-900"
                          >
                            Izinkan sekali
                          </button>
                          <button
                            onClick={() => jawabIzin(true, true)}
                            className="rounded-lg border border-emerald-700 bg-emerald-950/60 px-4 py-2 text-sm font-medium text-emerald-200 transition-colors hover:bg-emerald-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-neutral-900"
                            title="Izinkan tindakan ini dan semua tindakan serupa di session ini"
                          >
                            Izinkan selalu
                          </button>
                          <button
                            onClick={() => jawabIzin(false)}
                            className="ml-auto rounded-lg border border-red-800/80 bg-red-950/50 px-4 py-2 text-sm font-medium text-red-200 transition-colors hover:bg-red-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-2 focus-visible:ring-offset-neutral-900"
                          >
                            Tolak
                          </button>
                        </div>
                      </div>
                    </section>
                  )}

                  {sibuk && (
                    <div className="flex items-center gap-2 text-sm text-neutral-400">
                      <span
                        aria-hidden="true"
                        className="tl-marker tl-marker-running"
                      >
                        <span className="tl-ring" />
                        <span className="tl-dot" />
                      </span>
                      <span>
                        {label}... ({formatDurasi(detik)})
                      </span>
                    </div>
                  )}
                  <div ref={bawah} />
                </div>
                {sibuk && (
                  <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-56 bg-gradient-to-t from-neutral-950/80 via-neutral-950/40 to-transparent" />
                )}
              </main>

              {tampilanJadwal && !layarLebar && (
                <main
                  style={formJadwal ? { scrollbarWidth: "none" } : undefined}
                  className={
                    "scroll-tipis relative min-h-0 flex-1 overflow-y-auto bg-[radial-gradient(ellipse_at_50%_0%,rgba(234,88,12,0.09),transparent_55%)] px-4 py-8 sm:px-6 lg:py-12 " +
                    (formJadwal ? "[&::-webkit-scrollbar]:hidden" : "")
                  }
                >
                  <div className="jadwal-naik mx-auto w-full max-w-4xl">
                    <PanelJadwal
                      daftar={pekerjaanTerjadwal}
                      form={formJadwal}
                      setForm={setFormJadwal}
                      onSimpan={simpanFormJadwal}
                      onHapus={hapusJadwal}
                      onRiwayat={lihatRiwayatJadwal}
                      onTutup={tutupJadwal}
                      galat={galatJadwal}
                      folderSaatIni={projectPath}
                      modelSaatIni={model}
                      daftarModel={daftarModel}
                      effortSaatIni={effort}
                    />
                  </div>
                </main>
              )}

              {viewerGambar && (
                <div
                  className="fixed inset-0 z-50 flex items-center justify-center bg-black/90"
                  onClick={() => setViewerGambar(null)}
                  role="dialog"
                  aria-modal="true"
                  aria-label={`Pratinjau gambar: ${viewerGambar.nama}`}
                >
                  <button
                    onClick={() => setViewerGambar(null)}
                    className="absolute top-4 right-4 z-10 rounded-full bg-neutral-800/80 p-2 text-neutral-200 backdrop-blur-sm hover:bg-neutral-700 transition-colors"
                    aria-label="Tutup pratinjau"
                  >
                    ✕
                  </button>
                  <div className="relative max-w-[90vw] max-h-[90vh] p-2">
                    <img
                      src={viewerGambar.url}
                      alt={viewerGambar.nama}
                      className="max-w-full max-h-[90vh] object-contain"
                    />
                    <div className="mt-2 text-center text-sm text-neutral-300">
                      {viewerGambar.nama}
                    </div>
                  </div>
                </div>
              )}

              {!tampilanRouter && (sesiJadwal || lihatRiwayat) && (
                <footer className="border-t border-neutral-800 p-3">
                  <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2 rounded-xl bg-neutral-800 px-4 py-2.5 text-sm text-neutral-300">
                    <span className="min-w-0 truncate">
                      {lihatRiwayat
                        ? `Riwayat pekerjaan: ${lihatRiwayat.job.judul}`
                        : sibuk
                          ? "Pekerjaan terjadwal sedang berjalan"
                          : "Sesi pekerjaan terjadwal"}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setFormJadwal(null);
                          setTampilanJadwal(true);
                        }}
                        className="rounded-lg border border-neutral-600 px-3 py-1.5 text-xs text-neutral-200 hover:bg-neutral-700"
                      >
                        Daftar jadwal
                      </button>
                      {sibuk && !lihatRiwayat ? (
                        <button
                          type="button"
                          onClick={berhenti}
                          className="rounded-lg border border-red-900/80 px-3 py-1.5 text-xs text-red-300 hover:bg-red-950/60"
                        >
                          Berhenti
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={keluarSesiJadwal}
                          className="rounded-lg bg-orange-600 px-3 py-1.5 text-xs text-white hover:bg-orange-500"
                        >
                          {lihatRiwayat
                            ? "Tutup riwayat"
                            : "Kembali ke sesi biasa"}
                        </button>
                      )}
                    </div>
                  </div>
                </footer>
              )}

              {!tampilanRouter && !sesiJadwal && !lihatRiwayat && (
                <footer className="relative border-t border-neutral-800 p-3">
                  {pilihModel !== null && (
                    <div className="absolute inset-x-3 bottom-full mx-auto mb-2 max-w-3xl overflow-hidden rounded-xl border border-neutral-700 bg-neutral-800 shadow-lg">
                      <div className="border-b border-neutral-700 px-4 py-1.5 text-xs text-neutral-400">
                        Pilih model · ↑↓ untuk memilih · Enter untuk konfirmasi
                        · Esc untuk batal
                      </div>
                      {daftarModel.map((nama, i) => (
                        <button
                          key={nama}
                          onMouseEnter={() => setPilihModel(i)}
                          onClick={() => {
                            gantiModel(nama);
                            setPilihModel(null);
                            inputRef.current?.focus();
                          }}
                          className={
                            "flex w-full items-center justify-between gap-3 px-4 py-2 text-left font-mono text-sm " +
                            (i === pilihModel ? "bg-neutral-700" : "")
                          }
                        >
                          <span>{nama}</span>
                          {nama === model && (
                            <span className="text-xs text-orange-400">
                              dipakai
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                  {saran.length > 0 && (
                    <div
                      ref={commandDropdownRef}
                      className="cmd-dropdown absolute inset-x-3 bottom-full mx-auto mb-2 max-w-3xl"
                      role="listbox"
                      aria-label="Pilih perintah"
                    >
                      {saran.map((p, i) => (
                        <button
                          data-command-index={i}
                          key={p.nama}
                          role="option"
                          aria-selected={i === idxSaran}
                          onMouseEnter={() => setIdxSaran(i)}
                          onClick={() => {
                            setInput("");
                            perintah(p.nama);
                          }}
                          className={`cmd-dropdown-item ${i === idxSaran ? "selected" : ""}`}
                        >
                          <span className="cmd-dropdown-kbd">{p.nama}</span>
                          <span className="cmd-dropdown-desc">{p.ket}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {pilihSesi !== null && editJudulSesi === null && (
                    <div className="absolute inset-x-3 bottom-full mx-auto mb-2 max-w-3xl overflow-hidden rounded-xl border border-neutral-700 bg-neutral-800 shadow-lg">
                      <div className="border-b border-neutral-700 px-4 py-1.5 text-xs text-neutral-400">
                        Pilih sesi · ↑↓ untuk memilih · Enter untuk melanjutkan
                        · E untuk edit judul · Esc untuk batal
                      </div>
                      {daftarSesi.map((s, i) => (
                        <div
                          key={s.id}
                          onMouseEnter={() => setPilihSesi(i)}
                          className={
                            "flex w-full items-center justify-between gap-3 px-4 py-2 " +
                            (i === pilihSesi ? "bg-neutral-700" : "")
                          }
                        >
                          <button
                            onClick={() => {
                              kirimWs({
                                type: "command",
                                command: "session_resume",
                                arg: { id: s.id },
                              });
                              setPilihSesi(null);
                              inputRef.current?.focus();
                            }}
                            className="flex-1 truncate text-left"
                          >
                            {s.judul}
                          </button>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-xs text-neutral-500">
                              {waktuSingkat(s.waktu)}
                            </span>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditJudulSesi({ index: i, judul: s.judul });
                              }}
                              className="rounded p-1 text-neutral-400 hover:bg-neutral-600 hover:text-neutral-200 transition-colors"
                              title="Edit judul"
                            >
                              <IkonEdit />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {editJudulSesi !== null && (
                    <div className="absolute inset-x-3 bottom-full mx-auto mb-2 max-w-3xl rounded-xl border border-neutral-700 bg-neutral-800 shadow-lg">
                      <div className="border-b border-neutral-700 px-4 py-2 text-xs text-neutral-400">
                        Edit judul sesi · Enter simpan · Esc batal
                      </div>
                      <div className="p-4 space-y-3">
                        <input
                          autoFocus
                          defaultValue={editJudulSesi.judul}
                          onChange={(e) =>
                            setEditJudulSesi({
                              ...editJudulSesi,
                              judul: e.target.value,
                            })
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              const { index, judul } = editJudulSesi;
                              const sesi = daftarSesi[index];
                              if (sesi) {
                                kirimWs({
                                  type: "command",
                                  command: "session_resume",
                                  arg: { id: sesi.id, judul: judul.trim() },
                                });
                              }
                              setEditJudulSesi(null);
                              setPilihSesi(null);
                              inputRef.current?.focus();
                            } else if (e.key === "Escape") {
                              setEditJudulSesi(null);
                            }
                          }}
                          className="w-full rounded-lg bg-neutral-700 px-3 py-2 text-sm text-neutral-100 outline-none focus:ring-2 focus:ring-orange-500"
                          placeholder="Judul sesi"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            onClick={() => {
                              setEditJudulSesi(null);
                              inputRef.current?.focus();
                            }}
                            className="rounded-lg bg-neutral-600 px-3 py-1.5 text-xs hover:bg-neutral-500"
                          >
                            Batal
                          </button>
                          <button
                            onClick={() => {
                              const { index, judul } = editJudulSesi;
                              const sesi = daftarSesi[index];
                              if (sesi) {
                                kirimWs({
                                  type: "command",
                                  command: "session_resume",
                                  arg: { id: sesi.id, judul: judul.trim() },
                                });
                              }
                              setEditJudulSesi(null);
                              setPilihSesi(null);
                              inputRef.current?.focus();
                            }}
                            className="rounded-lg bg-orange-600 px-3 py-1.5 text-xs hover:bg-orange-500"
                          >
                            Simpan & Lanjutkan
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                  {lampiran.length > 0 && (
                    <div className="mx-auto mb-2 flex max-w-3xl flex-wrap gap-2">
                      {lampiran.map((l, i) => (
                        <div
                          key={i}
                          className="flex items-center gap-2 rounded-lg bg-neutral-800 py-1 pl-2 pr-1 text-xs"
                        >
                          {l.pratinjau && l.tipe?.startsWith("image/") ? (
                            <img
                              src={l.pratinjau}
                              alt={l.nama}
                              className="h-8 w-8 rounded object-cover cursor-zoom-in hover:opacity-80 transition-opacity"
                              onClick={() =>
                                setViewerGambar({
                                  url: l.pratinjau as string,
                                  nama: l.nama,
                                })
                              }
                              title="Klik untuk memperbesar"
                            />
                          ) : l.tipe === "application/pdf" ||
                            l.nama.endsWith(".pdf") ? (
                            <span className="text-blue-400" title="PDF">
                              📄
                            </span>
                          ) : l.tipe?.startsWith("text/") ||
                            l.nama.match(
                              /\.(md|txt|json|js|ts|jsx|tsx|py|rs|go|java|c|cpp|html|css|scss|yml|yaml|xml|sql|sh|bat|ps1)$/i,
                            ) ? (
                            <span className="text-green-400" title="File teks">
                              📝
                            </span>
                          ) : (
                            <span className="text-neutral-400" title="File">
                              📎
                            </span>
                          )}
                          <span className="max-w-40 truncate">{l.nama}</span>
                          <button
                            onClick={() =>
                              setLampiran((p) => p.filter((_, j) => j !== i))
                            }
                            className="rounded px-1.5 text-neutral-400 hover:bg-neutral-700 hover:text-white"
                            title="Hapus lampiran"
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="mx-auto flex max-w-3xl">
                    <input
                      ref={fileRef}
                      type="file"
                      multiple
                      hidden
                      onChange={(e) => {
                        tambahBerkas(Array.from(e.target.files ?? []));
                        e.target.value = "";
                      }}
                    />
                    <div className="flex-1 flex items-end gap-2 rounded-xl bg-neutral-800 px-3 py-2">
                      <button
                        onClick={() => fileRef.current?.click()}
                        disabled={sibuk}
                        title="Lampirkan gambar atau file"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded text-lg text-neutral-400 transition-all hover:text-neutral-200 disabled:opacity-40"
                      >
                        +
                      </button>
                      <textarea
                        ref={inputRef}
                        value={input}
                        onChange={(e) => {
                          setInput(e.target.value);
                          setIdxSaran(0);
                          setPilihModel(null);
                          setPilihSesi(null);
                        }}
                        onKeyDown={tekan}
                        onPaste={(e) => {
                          const f = Array.from(e.clipboardData.files);
                          if (f.length > 0) {
                            e.preventDefault();
                            tambahBerkas(f);
                          }
                        }}
                        rows={1}
                        placeholder="Tanyakan sesuatu... (Enter kirim, Shift+Enter baris baru)"
                        className="tscroll-tipis flex-1 resize-none overflow-y-auto bg-transparent outline-none placeholder:text-neutral-500"
                      />
                      {sibuk ? (
                        <button
                          onClick={berhenti}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded text-neutral-400 transition-all hover:text-neutral-200"
                          title="Stop"
                        >
                          ⏹
                        </button>
                      ) : (
                        <button
                          onClick={kirim}
                          disabled={
                            !terhubung ||
                            (!input.trim() && lampiran.length === 0)
                          }
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded text-neutral-400 transition-all hover:text-orange-400 disabled:opacity-40"
                          title="Kirim (Enter)"
                        >
                          ↑
                        </button>
                      )}
                    </div>
                  </div>
                </footer>
              )}
            </div>

            {layarLebar && (
              <aside
                aria-hidden={!tampilanJadwal}
                className={
                  "shrink-0 overflow-hidden border-neutral-800 bg-neutral-950/35 transition-[width,opacity] duration-300 ease-out motion-reduce:transition-none " +
                  (tampilanJadwal
                    ? "w-[min(44vw,560px)] border-l opacity-100"
                    : "w-0 border-l-0 opacity-0")
                }
              >
                <div
                  style={formJadwal ? { scrollbarWidth: "none" } : undefined}
                  className={
                    "scroll-tipis h-full w-[min(44vw,560px)] overflow-y-auto p-3 xl:p-4 " +
                    (formJadwal ? "[&::-webkit-scrollbar]:hidden" : "")
                  }
                >
                  {jadwalTerpasang && (
                    <div className="jadwal-geser h-full">
                      <PanelJadwal
                        penuh
                        daftar={pekerjaanTerjadwal}
                        form={formJadwal}
                        setForm={setFormJadwal}
                        onSimpan={simpanFormJadwal}
                        onHapus={hapusJadwal}
                        onRiwayat={lihatRiwayatJadwal}
                        onTutup={tutupJadwal}
                        galat={galatJadwal}
                        folderSaatIni={projectPath}
                        modelSaatIni={model}
                        daftarModel={daftarModel}
                        effortSaatIni={effort}
                      />
                    </div>
                  )}
                </div>
              </aside>
            )}
          </div>
        )}
        {!MODE_SISIP && panelSisip !== "tutup" && (
          <aside
            aria-label="Pekerjaan terjadwal yang sedang berjalan"
            className={
              "flex flex-col bg-neutral-950 " +
              (panelSisip !== "buka"
                ? "hidden"
                : modePanel === "kanan"
                  ? "w-[min(44vw,560px)] shrink-0 border-l border-neutral-800"
                  : modePanel === "bawah"
                    ? "h-[40vh] min-h-[240px] w-full shrink-0 border-t border-neutral-800"
                    : "fixed inset-0 z-40")
            }
          >
            <div className="flex shrink-0 items-center justify-between border-b border-neutral-800 px-3 py-1.5 text-xs text-neutral-400">
              <span>Pekerjaan terjadwal</span>
              <button
                type="button"
                onClick={() => setPanelSisip("sembunyi")}
                className="rounded-md border border-neutral-700 px-2 py-0.5 text-neutral-300 hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
              >
                Sembunyikan
              </button>
            </div>
            <iframe
              title="Pekerjaan terjadwal"
              src="/?jadwal=1&sisip=1"
              className="min-h-0 flex-1 border-0 bg-neutral-950"
            />
          </aside>
        )}
      </div>
      {!MODE_SISIP && panelSisip === "sembunyi" && (
        <button
          type="button"
          onClick={() => setPanelSisip("buka")}
          className="fixed bottom-4 right-4 z-30 rounded-full border border-sky-400/40 bg-neutral-900 px-3 py-1.5 text-xs text-sky-300 shadow-lg shadow-black/40 hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
        >
          Pekerjaan terjadwal berjalan
        </button>
      )}
    </div>
  );
}

const DaftarItem = memo(function DaftarItem({
  items,
  expanded,
  onToggle,
  onEdit,
  onRegenerate,
  setViewerGambar,
}: {
  items: Item[];
  expanded: Set<number>;
  onToggle: (i: number) => void;
  onEdit: (i: number, teksBaru: string) => void;
  onRegenerate: (i: number) => void;
  setViewerGambar: (val: { url: string; nama: string } | null) => void;
}) {
  return (
    <>
      {items.map((m, i) => {
        if (m.k === "saya")
          return (
            <PesanUser
              key={i}
              teks={m.teks}
              lampiran={m.lampiran}
              expanded={expanded.has(i)}
              onToggleExpand={() => onToggle(i)}
              onEdit={(t) => onEdit(i, t)}
              onCopy={() => navigator.clipboard.writeText(m.teks)}
              onRegenerate={() => onRegenerate(i)}
              setViewerGambar={setViewerGambar}
            />
          );
        if (m.k === "ai")
          return (
            <PesanAI
              key={i}
              teks={m.teks}
              durasiDetik={m.durasiDetik}
              onCopy={() => navigator.clipboard.writeText(m.teks)}
              onRegenerate={() => onRegenerate(i - 1)}
            />
          );
        if (m.k === "info")
          return (
            <div
              key={i}
              className="whitespace-pre-wrap text-sm italic text-neutral-400"
            >
              {m.teks}
            </div>
          );
        if (m.k === "error")
          return (
            <div
              key={i}
              role="alert"
              className="rounded-xl border border-red-500/40 bg-red-950/40 p-4 text-sm text-red-100 shadow-sm"
            >
              <div className="mb-2 flex items-center gap-2 font-semibold text-red-300">
                <span aria-hidden="true">⚠</span>
                <span>Terjadi kesalahan</span>
              </div>
              <div className="whitespace-pre-wrap break-words text-red-100/90">
                {m.teks}
              </div>
            </div>
          );
        const lanjutKeToolBerikutnya = items[i + 1]?.k === "alat";
        return (
          <div
            key={i}
            className="relative space-y-1 pb-2 pl-6 text-sm last:pb-0"
          >
            {lanjutKeToolBerikutnya && (
              <span
                aria-hidden="true"
                className={
                  "absolute left-[7px] top-3 bottom-[-1.75rem] w-0.5 origin-top " +
                  (m.galat ? "bg-red-500/50" : "bg-emerald-500/50") +
                  (m.selesai ? "" : " activity-connector-active")
                }
              />
            )}
            <div className="relative flex h-6 items-center gap-2">
              <span
                aria-hidden="true"
                className={
                  "tl-marker-anchor " +
                  (m.galat ? "is-error" : m.selesai ? "is-done" : "is-active")
                }
              >
                <span className="tl-marker">
                  <span className="tl-ring" />
                  <span className="tl-dot" />
                </span>
              </span>
              <span className="font-semibold">{m.ringkas}</span>
            </div>
            {m.detail && (
              <div className="break-all font-mono text-xs text-neutral-500">
                {m.detail}
              </div>
            )}
            {m.selesai &&
              !m.galat &&
              (m.nama === "Edit" || m.nama === "Write") && (
                <div>
                  <IsiAlat nama={m.nama} input={m.input} />
                </div>
              )}
          </div>
        );
      })}
    </>
  );
});
