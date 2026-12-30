// Smoke test e2e: spawn server lewat stdio, panggil semua tool, verifikasi hasil.
// Jalankan: npm run smoke
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from("$ProgressPreference='SilentlyContinue';" + script, 'utf16le').toString('base64')], { encoding: 'utf8' });

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['index.js'],
  cwd: import.meta.dirname,
  env: { ...process.env },
  stderr: 'inherit'
});
const client = new Client({ name: 'mcp-winutils-smoke', version: '0.1.0' });
await client.connect(transport);

const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
assert.deepEqual(names, ['battery', 'clipboard_read', 'clipboard_write', 'disk_usage', 'env', 'focus_window', 'kill_port', 'kill_process', 'list_ports', 'list_windows', 'network_info', 'notify', 'screenshot', 'screenshot_window', 'system_info', 'top_processes']);
console.log('tools:', names.join(', '));

const original = (await client.callTool({ name: 'clipboard_read', arguments: {} })).content[0].text;
const weird = 'uji "quote" \'single\' baris2\nunicode: \u65e5\u672c\u8a9e \u2713';
await client.callTool({ name: 'clipboard_write', arguments: { text: weird } });
const read = (await client.callTool({ name: 'clipboard_read', arguments: {} })).content[0].text;
assert.equal(read, weird, 'clipboard roundtrip harus persis sama');
const restoreText = original.startsWith('(clipboard kosong') ? '' : original;
await client.callTool({ name: 'clipboard_write', arguments: { text: restoreText } });
console.log('clipboard roundtrip ok (clipboard asli dikembalikan)');

// clipboard_read: gambar (meta + save_to PNG), clipboard kosong, save_to saat teks.
ps(`Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 40, 30
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::Red)
$g.Dispose()
[System.Windows.Forms.Clipboard]::SetImage($bmp)
$bmp.Dispose()`);
const shot = join(tmpdir(), 'mcp-winutils-smoke-shot.png');
rmSync(shot, { force: true });
const imgMeta = (await client.callTool({ name: 'clipboard_read', arguments: {} })).content[0].text;
assert.match(imgMeta, /gambar: 40x30/, 'clipboard_read harus melaporkan dimensi gambar');
assert.match(imgMeta, /save_to/, 'tanpa save_to harus menyarankan save_to');
const imgSaved = (await client.callTool({ name: 'clipboard_read', arguments: { save_to: shot } })).content[0].text;
assert.match(imgSaved, /disimpan: /, 'save_to harus melaporkan file tersimpan');
const png = readFileSync(shot);
assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'file tersimpan harus PNG valid');
ps(`Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Clipboard]::Clear()`);
const emptied = (await client.callTool({ name: 'clipboard_read', arguments: {} })).content[0].text;
assert.match(emptied, /clipboard kosong/, 'clipboard kosong harus pesan jelas');
await client.callTool({ name: 'clipboard_write', arguments: { text: 'halo' } });
const nonImage = await client.callTool({ name: 'clipboard_read', arguments: { save_to: shot } });
assert.equal(nonImage.isError, true, 'save_to saat clipboard teks harus isError');
await client.callTool({ name: 'clipboard_write', arguments: { text: restoreText } });
rmSync(shot, { force: true });
console.log('clipboard_read ok (gambar 40x30 + save_to PNG + kosong + non-gambar)');

// screenshot: PNG seluruh layar ke file temp, header valid, format balikan, ext negatif.
const shotFile = join(tmpdir(), 'mcp-winutils-smoke-screenshot.png');
rmSync(shotFile, { force: true });
const shotRes = (await client.callTool({ name: 'screenshot', arguments: { save_to: shotFile } })).content[0].text;
assert.match(shotRes, /screenshot: \d+x\d+ -> .+ \(\d+\.\d+ MB\)/, 'screenshot harus melaporkan dimensi + path + ukuran');
const shotPng = readFileSync(shotFile);
assert.deepEqual([...shotPng.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'file screenshot harus PNG valid');
assert.ok(shotPng.length > 1000, 'PNG screenshot harus berisi data layar');
const shotExt = await client.callTool({ name: 'screenshot', arguments: { save_to: shotFile.replace('.png', '.jpg') } });
assert.equal(shotExt.isError, true, 'save_to non-png harus isError');
rmSync(shotFile, { force: true });
console.log('screenshot ok (png valid + dimensi + ext negatif)');

// screenshot_window: notepad dibuka → PNG window valid + info; judul tidak ada = error.
ps('Start-Process notepad');
await new Promise((r) => setTimeout(r, 1500));
const winFile = join(tmpdir(), 'mcp-winutils-smoke-win.png');
rmSync(winFile, { force: true });
const winShot = (await client.callTool({ name: 'screenshot_window', arguments: { title: 'Notepad', save_to: winFile } })).content[0].text;
assert.match(winShot, /window shot: \d+x\d+ -> .+ \[notepad:/i, 'screenshot_window harus melaporkan window notepad');
const winPng = readFileSync(winFile);
assert.deepEqual([...winPng.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'PNG window valid');
const winMissing = await client.callTool({ name: 'screenshot_window', arguments: { title: 'judul-tidak-ada-xyz-123' } });
assert.equal(winMissing.isError, true, 'judul tidak ada harus isError');
ps('Stop-Process -Name notepad -Force -ErrorAction SilentlyContinue');
rmSync(winFile, { force: true });
console.log('screenshot_window ok (notepad PNG + negatif)');

const ports = (await client.callTool({ name: 'list_ports', arguments: {} })).content[0].text;
assert.match(ports, /\d+\s+\S+ \(pid \d+\)/, 'list_ports harus menemukan minimal satu listener (mis. RDP/9router)');
console.log('list_ports ok, contoh:\n' + ports.split('\n').slice(0, 5).join('\n'));

const disk = (await client.callTool({ name: 'disk_usage', arguments: {} })).content[0].text;
assert.match(disk, /[A-Z]:\s+\d/, 'disk_usage harus menampilkan minimal satu drive');
console.log('disk_usage ok:\n' + disk);

// system_info: laporan OS/CPU/RAM/uptime harus muncul.
const sysinfo = (await client.callTool({ name: 'system_info', arguments: {} })).content[0].text;
assert.match(sysinfo, /OS: /, 'system_info harus melaporkan OS');
assert.match(sysinfo, /CPU: .*\(\d+C\/\d+T\)/, 'system_info harus melaporkan CPU + core/thread');
assert.match(sysinfo, /RAM: .*\(free .* GB\)/, 'system_info harus melaporkan RAM total + free');
assert.match(sysinfo, /uptime: \d+d \d+h/, 'system_info harus melaporkan uptime');
console.log('system_info ok:\n' + sysinfo.split('\n').slice(0, 2).join('\n'));

// Window positif: bikin notepad sendiri biar tidak mencuri fokus window user.
ps('Start-Process notepad');
await new Promise((r) => setTimeout(r, 1500));
const focused = await client.callTool({ name: 'focus_window', arguments: { title: 'Notepad' } });
assert.match(focused.content[0].text, /focused: notepad/i, 'focus_window harus menemukan notepad');
const missing = await client.callTool({ name: 'focus_window', arguments: { title: 'judul-tidak-ada-xyz-123' } });
assert.equal(missing.isError, true, 'judul tidak ada harus isError');
ps('Stop-Process -Name notepad -Force -ErrorAction SilentlyContinue');
console.log('focus_window ok (positif + negatif)');

// list_windows: notepad harus kelihatan; filter kena; filter kosong pesan jelas.
ps('Start-Process notepad');
await new Promise((r) => setTimeout(r, 1500));
const wins = (await client.callTool({ name: 'list_windows', arguments: {} })).content[0].text;
assert.match(wins, /notepad/i, 'list_windows harus melihat notepad yang baru dibuka');
const winsFiltered = (await client.callTool({ name: 'list_windows', arguments: { title: 'NotePad' } })).content[0].text;
assert.match(winsFiltered, /notepad/i, 'filter judul harus menemukan notepad');
const winsNone = (await client.callTool({ name: 'list_windows', arguments: { title: 'judul-tidak-ada-xyz-123' } })).content[0].text;
assert.match(winsNone, /tidak ada window/, 'filter tanpa hasil harus pesan jelas');
ps('Stop-Process -Name notepad -Force -ErrorAction SilentlyContinue');
console.log('list_windows ok (daftar + filter + kosong)');

// network_info: hostname + minimal satu IPv4.
const netOut = (await client.callTool({ name: 'network_info', arguments: {} })).content[0].text;
assert.match(netOut, /hostname: \S+/, 'network_info harus melaporkan hostname');
assert.match(netOut, /IPv4: \d+\.\d+\.\d+\.\d+/, 'network_info harus melaporkan IPv4');
console.log(`network_info ok (${netOut.split('\n')[0]})`);

// battery: laptop ini ada baterai → format charge% (status).
const batOut = (await client.callTool({ name: 'battery', arguments: {} })).content[0].text;
assert.match(batOut, /battery: \d+% \((on AC|discharging|full|low|critical)[^)]*\)/, 'battery harus melaporkan charge + status');
console.log(`battery ok (${batOut})`);

// env: TEMP terisi, nama ngawur = (tidak diset), tanpa arg = error.
const envOut = (await client.callTool({ name: 'env', arguments: { name: 'TEMP' } })).content[0].text;
assert.match(envOut, /env TEMP: [A-Za-z]:\\/, 'env TEMP harus path');
const envMissing = (await client.callTool({ name: 'env', arguments: { name: 'TIDAK_ADA_XYZ_123' } })).content[0].text;
assert.equal(envMissing, 'env TIDAK_ADA_XYZ_123: (tidak diset)', 'env tidak ada harus (tidak diset)');
const envNoArg = await client.callTool({ name: 'env', arguments: {} });
assert.equal(envNoArg.isError, true, 'env tanpa name harus isError');
console.log('env ok (TEMP + tidak diset + negatif)');

// kill_process: bunuh notepad lewat nama (plus akhiran .exe), lalu kasus negatif.
ps('Start-Process notepad');
await new Promise((r) => setTimeout(r, 1500));
const killed = await client.callTool({ name: 'kill_process', arguments: { name: 'notepad.exe', force: true } });
assert.match(killed.content[0].text, /killed 1\/1[\s\S]*notepad/i, 'kill_process harus melaporkan notepad mati');
const zombie = await client.callTool({ name: 'kill_process', arguments: { name: 'proses-tidak-ada-xyz-123' } });
assert.equal(zombie.isError, true, 'nama proses tidak ada harus isError');
console.log('kill_process ok (notepad.exe dibunuh lewat nama + kasus negatif)');

// top_processes: default (>= 5 baris), count=3 tepat 3 baris, urut memori desc.
const top = (await client.callTool({ name: 'top_processes', arguments: {} })).content[0].text;
assert.ok(top.trim().split('\n').length >= 5, 'top_processes default harus >= 5 baris');
const top3 = (await client.callTool({ name: 'top_processes', arguments: { count: 3 } })).content[0].text;
const top3Lines = top3.trim().split('\n');
assert.equal(top3Lines.length, 3, 'count=3 harus tepat 3 baris');
const mems = top3Lines.map((l) => parseFloat(l.trim()));
assert.deepEqual(mems, [...mems].sort((a, b) => b - a), 'baris harus urut memori menurun');
console.log('top_processes ok (default + count=3 + urut desc)');

const notify = await client.callTool({ name: 'notify', arguments: { title: 'mcp-winutils', message: 'Smoke test lolos' } });
assert.equal(notify.content[0].text, 'notified: mcp-winutils');
console.log('notify ok \u2014 toast harusnya muncul di pojok kanan bawah layar');

await client.close();
console.log('SMOKE OK');
