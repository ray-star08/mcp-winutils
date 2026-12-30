# mcp-winutils

MCP server berisi util Windows harian untuk AI agent. Tanpa dependency selain MCP SDK — semua lewat PowerShell bawaan.

Repo ini juga kendaraan commit harian: tiap hari nambah/perbaiki tool yang **beneran kepake**, bukan commit kosong.

## Tools

| Tool | Fungsi |
|------|--------|
| `notify` | Toast notification Windows (penanda tugas panjang selesai) |
| `clipboard_read` | Baca clipboard: teks, atau metadata gambar (opsional `save_to` untuk simpan ke file) |
| `battery` | Status baterai (charge % + on AC/discharging + estimasi) |
| `env` | Baca environment variable (`env NAME`) |
| `clipboard_write` | Tulis clipboard |
| `network_info` | Hostname + IPv4 lokal + gateway + DNS |
| `screenshot` | Tangkap seluruh layar ke PNG (opsional `save_to`) |
| `screenshot_window` | Tangkap satu window ke PNG (dibawa ke depan dulu; opsi `save_to`) |
| `disk_usage` | Ruang disk per drive (free / total GB) |
| `system_info` | Ringkasan mesin: OS, CPU (core/thread), RAM, GPU, uptime |
| `focus_window` | Bawa window ke depan berdasarkan judul |
| `list_ports` | Port TCP yang listen + proses pemiliknya (opsional filter `port`) |
| `list_windows` | Daftar window terbuka (pid, proses, judul; opsional filter judul) |
| `kill_port` | Matikan proses yang listen di port tertentu ("port already in use") |
| `kill_process` | Matikan proses berdasarkan nama (mis. zombie sisa test; opsi `force`) |
| `top_processes` | Proses paling boros memori (opsional `count`, default 10) |

## Jalan

```sh
npm install
npm run smoke   # e2e: spawn server, panggil semua tool
```

## Config opencode

```json
"winutils": {
  "type": "local",
  "command": ["node", "C:/Users/Gynda/source/repos/mcp-winutils/index.js"]
}
```

## Catatan

- Output PowerShell di-encode base64 karena PowerShell 5.1 menulis stdout pakai codepage sistem, bukan UTF-8.
- `kill_port` hanya menyentuh proses yang benar-benar listen di port itu.
- `kill_process` mencocokkan nama persis (case-insensitive, akhiran `.exe` opsional) tanpa wildcard, supaya tidak salah kill massal.
- `clipboard_read` mendeteksi gambar di clipboard (mis. Win+Shift+S): laporan dimensi + ukuran, bisa simpan file lewat `save_to`.
