#!/usr/bin/env node
// mcp-winutils: util Windows harian buat agent — toast, clipboard, port doctor.
// ponytail: satu file dulu; pecah per-tool kalau sudah lewat ~10 tool.
import { execFile } from 'node:child_process';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';

const APP_ID = 'mcp-winutils';

// Output PowerShell dikirim sebagai base64 supaya aman dari encoding console
// (PowerShell 5.1 menulis stdout dengan codepage sistem, bukan UTF-8).
const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const psVar = (name, value) =>
  `$${name} = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(value)}'))`;

function ps(script) {
  return new Promise((resolve, reject) => {
    // $ProgressPreference: cegah stream CLIXML kotor di stderr (PS agresif soal progress).
    const encoded = Buffer.from("$ProgressPreference='SilentlyContinue';" + script, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) =>
        err ? reject(new Error((stderr || '').trim() || err.message)) : resolve(String(stdout).trim())
    );
  });
}

const ok = (text) => ({ content: [{ type: 'text', text }] });
const fail = (text) => ({ content: [{ type: 'text', text }], isError: true });

// Peta PID → nama proses, dipakai oleh tool port.
const PS_PROC_MAP = `$procs = @{}; Get-Process | ForEach-Object { $procs[[int]$_.Id] = $_.ProcessName }`;

function createServer() {
  const server = new McpServer({ name: APP_ID, version: '0.1.0' });

  server.registerTool(
    'notify',
    {
      title: 'Windows toast notification',
      description: 'Tampilkan notifikasi toast Windows. Pakai untuk memberitahu user saat tugas panjang selesai.',
      inputSchema: z.object({
        title: z.string().describe('Judul notifikasi'),
        message: z.string().describe('Isi notifikasi')
      })
    },
    async ({ title, message }) => {
      try {
        await ps(`
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]
$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime]
${psVar('title', title)}
${psVar('msg', message)}
$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$texts = $t.GetElementsByTagName('text')
$null = $texts.Item(0).AppendChild($t.CreateTextNode($title))
$null = $texts.Item(1).AppendChild($t.CreateTextNode($msg))
$n = [Windows.UI.Notifications.ToastNotification]::new($t)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${APP_ID}').Show($n)
`);
        return ok(`notified: ${title}`);
      } catch (e) {
        return fail(`gagal kirim toast: ${e.message}`);
      }
    }
  );

  server.registerTool(
    'clipboard_read',
    {
      title: 'Read clipboard',
      description: 'Baca isi clipboard (teks).',
      inputSchema: z.object({})
    },
    async () => {
      const raw = await ps(
        `$t = Get-Clipboard -Raw -ErrorAction SilentlyContinue
if ($null -eq $t) { '' } else { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t)) }`
      );
      const text = raw ? Buffer.from(raw, 'base64').toString('utf8') : '';
      return ok(text === '' ? '(clipboard kosong)' : text);
    }
  );

  server.registerTool(
    'clipboard_write',
    {
      title: 'Write clipboard',
      description: 'Tulis teks ke clipboard.',
      inputSchema: z.object({ text: z.string().describe('Teks yang mau dicopy') })
    },
    async ({ text }) => {
      const len = await ps(`${psVar('text', text)}
Set-Clipboard -Value $text
$text.Length`);
      return ok(`copied ${len} chars`);
    }
  );

  server.registerTool(
    'disk_usage',
    {
      title: 'Disk usage',
      description: 'Ruang disk per drive (free / total GB).',
      inputSchema: z.object({})
    },
    async () => {
      const raw = await ps(`
$out = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [pscustomobject]@{ drive = $_.DeviceID; freeGB = [math]::Round($_.FreeSpace / 1GB, 1); sizeGB = [math]::Round($_.Size / 1GB, 1) } } | Sort-Object drive)
ConvertTo-Json -InputObject $out -Compress`);
      const parsed = JSON.parse(raw || '[]');
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      if (rows.length === 0) return ok('(tidak ada drive tetap)');
      return ok(rows.map((d) => `${d.drive} ${String(d.freeGB).padStart(6)} / ${String(d.sizeGB).padStart(6)} GB free`).join('\n'));
    }
  );

  server.registerTool(
    'focus_window',
    {
      title: 'Focus window',
      description: 'Bawa window ke depan berdasarkan sebagian judulnya (case-insensitive). Berguna sebelum screenshot atau aksi yang butuh window tertentu aktif.',
      inputSchema: z.object({ title: z.string().describe('Bagian judul window yang dicari, mis. "Notepad"') })
    },
    async ({ title }) => {
      const raw = await ps(`
${psVar('needle', title)}
Add-Type -Namespace Win32 -Name Foreground -MemberDefinition '
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);'
$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$needle*" } | Select-Object -First 1
if (-not $p) { 'NOT_FOUND' } else {
  [Win32.Foreground]::ShowWindowAsync($p.MainWindowHandle, 9) | Out-Null
  [Win32.Foreground]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
  "$($p.ProcessName) :: $($p.MainWindowTitle)"
}`);
      if (raw === 'NOT_FOUND') return fail(`tidak ada window dengan judul mengandung "${title}"`);
      return ok(`focused: ${raw}`);
    }
  );

  server.registerTool(
    'list_ports',
    {
      title: 'List listening TCP ports',
      description: 'Daftar port TCP yang sedang listen beserta proses pemiliknya. Berguna saat dev: port bentrok, "address already in use", dsb.',
      inputSchema: z.object({
        port: z.number().int().min(1).max(65535).optional().describe('Opsional: filter satu port saja')
      })
    },
    async ({ port }) => {
      const raw = await ps(`
$conns = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue)
${PS_PROC_MAP}
$out = @($conns | ForEach-Object { [pscustomobject]@{ port = [int]$_.LocalPort; address = $_.LocalAddress; pid = [int]$_.OwningProcess; process = $procs[[int]$_.OwningProcess] } } | Sort-Object port)
ConvertTo-Json -InputObject $out -Compress`);
      const parsed = JSON.parse(raw || '[]');
      const lo = new Set(['127.0.0.1', '::1']);
      // Satu port bisa punya beberapa entri (IPv4/IPv6/loopback); tampilkan satu
      // baris per port+pid dan menangkan alamat yang paling luas (bukan loopback).
      const rows = [...new Map(
        (Array.isArray(parsed) ? parsed : [parsed])
          .filter((r) => !port || r.port === port)
          .sort((a, b) => lo.has(a.address) - lo.has(b.address))
          .map((r) => [r.port + '/' + r.pid, r])
      ).values()];
      if (rows.length === 0) return ok(port ? `(tidak ada listener di port ${port})` : '(tidak ada listener TCP)');
      return ok(rows.map((r) => `${String(r.port).padStart(5)}  ${r.process ?? '?'} (pid ${r.pid})${lo.has(r.address) ? ' [loopback]' : ''}`).join('\n'));
    }
  );

  server.registerTool(
    'kill_port',
    {
      title: 'Kill process on port',
      description: 'Matikan proses yang listen di port TCP tertentu (solusi cepat "port already in use"). Hanya menyentuh proses yang memang listen di port itu.',
      inputSchema: z.object({ port: z.number().int().min(1).max(65535).describe('Port TCP yang mau dibebaskan') })
    },
    async ({ port }) => {
      const raw = await ps(`
$conns = @(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue)
if ($conns.Count -eq 0) { 'NONE'; exit 0 }
${PS_PROC_MAP}
foreach ($targetPid in ($conns | ForEach-Object { [int]$_.OwningProcess } | Sort-Object -Unique)) {
  $name = $procs[$targetPid]
  try { Stop-Process -Id $targetPid -Force -ErrorAction Stop; "killed $targetPid ($name)" }
  catch { "gagal kill $targetPid ($name): $($_.Exception.Message)" }
}
Start-Sleep -Milliseconds 300
if (@(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue).Count -eq 0) { 'port ${port} bebas' } else { 'port ${port} masih ada listener' }`);
      if (raw === 'NONE') return ok(`(tidak ada listener di port ${port})`);
      return ok(raw);
    }
  );

  server.registerTool(
    'kill_process',
    {
      title: 'Kill process by name',
      description: 'Matikan semua proses dengan nama tertentu (mis. `node` zombie sisa test yang tidak listen di port). Nama dicocokkan persis, case-insensitive (akhiran .exe opsional), tanpa wildcard — mencegah kill massal tak sengaja. Untuk proses yang listen di port, pakai kill_port.',
      inputSchema: z.object({
        name: z.string().min(1).describe('Nama proses persis, mis. "node" atau "notepad.exe"'),
        force: z.boolean().optional().describe('Pakai Stop-Process -Force')
      })
    },
    async ({ name, force }) => {
      const target = name.replace(/\.exe$/i, '');
      const raw = await ps(`
${psVar('needle', target)}
$needle = [System.Management.Automation.WildcardPattern]::Escape($needle)
$targets = @(Get-Process -Name $needle -ErrorAction SilentlyContinue)
if ($targets.Count -eq 0) { 'NONE'; exit 0 }
$out = @($targets | ForEach-Object {
  $p = $_
  $path = $null
  try { $path = $p.Path } catch { }
  try {
    Stop-Process -Id $p.Id${force ? ' -Force' : ''} -ErrorAction Stop
    [pscustomobject]@{ pid = [int]$p.Id; name = $p.ProcessName; path = $path; killed = $true; error = $null }
  } catch {
    [pscustomobject]@{ pid = [int]$p.Id; name = $p.ProcessName; path = $path; killed = $false; error = $_.Exception.Message }
  }
})
ConvertTo-Json -InputObject $out -Compress`);
      if (raw === 'NONE') return fail(`tidak ada proses bernama "${target}"`);
      const parsed = JSON.parse(raw || '[]');
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const line = (r) => `${r.pid} ${r.name}${r.path ? ` \u2014 ${r.path}` : ''}`;
      const killed = rows.filter((r) => r.killed);
      const failed = rows.filter((r) => !r.killed);
      const parts = [`killed ${killed.length}/${rows.length}:`];
      if (killed.length) parts.push('  ' + killed.map(line).join('\n  '));
      if (failed.length) parts.push('gagal:\n  ' + failed.map((r) => `${line(r)} (${r.error})`).join('\n  '));
      const text = parts.join('\n');
      return killed.length ? ok(text) : fail(text);
    }
  );

  return server;
}

serveStdio(createServer);
console.error(`${APP_ID} running on stdio`);
