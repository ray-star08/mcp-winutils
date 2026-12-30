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
      description: 'Baca isi clipboard: teks, atau metadata gambar (mis. hasil Win+Shift+S) dengan parameter save_to opsional untuk menyimpannya ke file.',
      inputSchema: z.object({
        save_to: z.string().optional().describe('Untuk clipboard berisi gambar: path file tujuan .png/.jpg/.bmp (default .png). Diabaikan kalau clipboard berisi teks.')
      })
    },
    async ({ save_to }) => {
      const raw = await ps(`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
${save_to ? psVar('savePath', save_to) : '$savePath = $null'}
$img = $null
try { $img = [System.Windows.Forms.Clipboard]::GetImage() } catch { }
if ($img) {
  $w = $img.Width
  $h = $img.Height
  $fmtNames = @()
  try { $fmtNames = @([System.Windows.Forms.Clipboard]::GetDataObject().GetFormats() | Where-Object { $_ -like '*bitmap*' -or $_ -like '*png*' -or $_ -like '*image*' -or $_ -like '*dib*' }) } catch { }
  $ms = New-Object System.IO.MemoryStream
  $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $pngBytes = $ms.Length
  $ms.Dispose()
  $saved = $null
  $saveErr = $null
  if ($savePath) {
    try {
      $full = [System.IO.Path]::GetFullPath($savePath)
      $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
      $ifmt = [System.Drawing.Imaging.ImageFormat]::Png
      if ($ext -eq '.jpg' -or $ext -eq '.jpeg') { $ifmt = [System.Drawing.Imaging.ImageFormat]::Jpeg }
      elseif ($ext -eq '.bmp') { $ifmt = [System.Drawing.Imaging.ImageFormat]::Bmp }
      $img.Save($full, $ifmt)
      $saved = $full
    } catch { $saveErr = $_.Exception.Message }
  }
  $img.Dispose()
  ConvertTo-Json -InputObject ([pscustomobject]@{ kind = 'image'; formats = @($fmtNames); width = $w; height = $h; pngBytes = [long]$pngBytes; saved = $saved; saveError = $saveErr }) -Compress
  exit 0
}
$t = Get-Clipboard -Raw -ErrorAction SilentlyContinue
if ($null -eq $t -or $t -eq '') { 'EMPTY'; exit 0 }
if ($savePath) { 'SAVE_NONIMAGE'; exit 0 }
ConvertTo-Json -InputObject ([pscustomobject]@{ kind = 'text'; b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t)) }) -Compress`);
      if (raw === 'EMPTY') return ok('(clipboard kosong \u2014 tidak ada teks atau gambar)');
      if (raw === 'SAVE_NONIMAGE') return fail('clipboard berisi teks, bukan gambar \u2014 save_to hanya berlaku untuk gambar (baca teks tanpa save_to)');
      const data = JSON.parse(raw);
      if (data.kind === 'text') return ok(Buffer.from(data.b64, 'base64').toString('utf8'));
      const kb = data.pngBytes / 1024;
      const size = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(kb))} KB`;
      const fmts = data.formats || [];
      const lines = [`gambar: ${data.width}x${data.height}, ~${size} sebagai png${fmts.length ? ` (format clipboard: ${fmts.join(', ')})` : ''}`];
      if (data.saved) lines.push(`disimpan: ${data.saved}`);
      else if (data.saveError) lines.push(`gagal simpan: ${data.saveError}`);
      else lines.push('(pakai save_to untuk menyimpan ke file)');
      return ok(lines.join('\n'));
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
    'network_info',
    {
      title: 'Ringkasan jaringan',
      description: 'Hostname + alamat IPv4 lokal (non-loopback), gateway default, dan DNS server. Buat cek IP LAN cepat tanpa ipconfig.',
      inputSchema: z.object({})
    },
    async () => {
      const raw = await ps(`
$ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -notlike '169.254.*' } | ForEach-Object { "$($_.IPAddress)/$($_.PrefixLength) ($($_.InterfaceAlias))" })
$gw = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty NextHop
$dns = @(Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.ServerAddresses.Count -gt 0 } | ForEach-Object { $_.ServerAddresses } | Sort-Object -Unique)
ConvertTo-Json -InputObject ([pscustomobject]@{ hostname = $env:COMPUTERNAME; ips = $ips; gateway = $gw; dns = $dns }) -Compress`);
      const d = JSON.parse(raw);
      const lines = [`hostname: ${d.hostname}`, ...d.ips.map((ip) => `IPv4: ${ip}`)];
      if (d.gateway) lines.push(`gateway: ${d.gateway}`);
      if (d.dns && d.dns.length) lines.push(`DNS: ${d.dns.join(', ')}`);
      return ok(lines.join('\n'));
    }
  );

  server.registerTool(
    'env',
    {
      title: 'Baca environment variable',
      description: 'Baca satu environment variable proses ini (scope Process, tidak case-sensitive). Balikannya nilai, atau "(tidak diset)" kalau kosong/absen.',
      inputSchema: z.object({
        name: z.string().describe('Nama variable, mis. TEMP atau JAVA_HOME')
      })
    },
    async ({ name }) => {
      const raw = await ps(`${psVar('n', name)}
$v = [Environment]::GetEnvironmentVariable($n)
if ($null -eq $v -or $v -eq '') { 'EMPTY_SENTINEL' } else { $v }`);
      if (raw === 'EMPTY_SENTINEL') return ok(`env ${name}: (tidak diset)`);
      return ok(`env ${name}: ${raw}`);
    }
  );

  server.registerTool(
    'battery',
    {
      title: 'Status baterai',
      description: 'Persentase charge + status (on AC / discharging / full / low / critical). Saat discharging ikut estimasi sisa waktu. Desktop tanpa baterai balikan pesan jelas.',
      inputSchema: z.object({})
    },
    async () => {
      const raw = await ps(`
$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $b) { 'NO_BATTERY'; exit 0 }
$status = switch ([int]$b.BatteryStatus) { 1 {'discharging'} 2 {'on AC'} 3 {'full'} 4 {'low'} 5 {'critical'} default {"kode $($b.BatteryStatus)"} }
$est = $null
if ([int]$b.BatteryStatus -eq 1 -and [int]$b.EstimatedRunTime -gt 0 -and [int]$b.EstimatedRunTime -lt 71582788) { $est = [int]$b.EstimatedRunTime }
ConvertTo-Json -InputObject ([pscustomobject]@{ charge = [int]$b.EstimatedChargeRemaining; status = $status; estMin = $est }) -Compress`);
      if (raw === 'NO_BATTERY') return ok('battery: tidak ada baterai (desktop)');
      const d = JSON.parse(raw);
      let extra = '';
      if (d.estMin) {
        const h = Math.floor(d.estMin / 60);
        const m = d.estMin % 60;
        extra = `, ~${h > 0 ? `${h}j ` : ''}${m}m lagi`;
      }
      return ok(`battery: ${d.charge}% (${d.status}${extra})`);
    }
  );

  server.registerTool(
    'screenshot',
    {
      title: 'Screenshot desktop',
      description: 'Tangkap seluruh layar (semua monitor) sebagai PNG. Opsional save_to; tanpa itu file dibuat di %TEMP% dengan nama ber-cap waktu. Balikannya dimensi + path + ukuran — agent bisa langsung baca file PNG-nya.',
      inputSchema: z.object({
        save_to: z.string().optional().describe('Path file tujuan .png (default: %TEMP%\\mcp-winutils-shot-<waktu>.png)')
      })
    },
    async ({ save_to }) => {
      const raw = await ps(`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
${save_to ? psVar('savePath', save_to) : '$savePath = $null'}
if (-not $savePath) { $savePath = Join-Path $env:TEMP ('mcp-winutils-shot-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.png') }
$full = [System.IO.Path]::GetFullPath($savePath)
if (-not $full.ToLowerInvariant().EndsWith('.png')) { 'BAD_EXT'; exit 0 }
$bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$g.Dispose()
$bmp.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
ConvertTo-Json -InputObject ([pscustomobject]@{ path = $full; width = [int]$bounds.Width; height = [int]$bounds.Height; bytes = [long](Get-Item $full).Length }) -Compress`);
      if (raw === 'BAD_EXT') return fail('save_to harus berakhiran .png');
      const d = JSON.parse(raw);
      const mb = d.bytes / 1024 / 1024;
      return ok(`screenshot: ${d.width}x${d.height} -> ${d.path} (${mb.toFixed(2)} MB)`);
    }
  );

  server.registerTool(
    'screenshot_window',
    {
      title: 'Screenshot a window',
      description: 'Tangkap satu window (cari lewat sebagian judul) ke PNG: window dibawa ke depan dulu, lalu region-nya difoto. Opsional save_to (default %TEMP%).',
      inputSchema: z.object({
        title: z.string().describe('Bagian judul window, mis. "Notepad"'),
        save_to: z.string().optional().describe('Path file tujuan .png (default: %TEMP%\\mcp-winutils-win-<waktu>.png)')
      })
    },
    async ({ title, save_to }) => {
      const raw = await ps(`
${psVar('needle', title)}
${save_to ? psVar('savePath', save_to) : '$savePath = $null'}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -Namespace Win32 -Name W -MemberDefinition '
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);'
$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$needle*" } | Select-Object -First 1
if (-not $p) { 'NOT_FOUND'; exit 0 }
[Win32.W]::ShowWindowAsync($p.MainWindowHandle, 9) | Out-Null
[Win32.W]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 400
$rect = New-Object Win32.W+RECT
[Win32.W]::GetWindowRect($p.MainWindowHandle, [ref]$rect) | Out-Null
$w = $rect.Right - $rect.Left
$h = $rect.Bottom - $rect.Top
if ($w -le 0 -or $h -le 0) { 'BAD_RECT'; exit 0 }
if (-not $savePath) { $savePath = Join-Path $env:TEMP ('mcp-winutils-win-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.png') }
$full = [System.IO.Path]::GetFullPath($savePath)
if (-not $full.ToLowerInvariant().EndsWith('.png')) { 'BAD_EXT'; exit 0 }
$bmp = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size $w, $h))
$g.Dispose()
$bmp.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
ConvertTo-Json -InputObject ([pscustomobject]@{ path = $full; width = [int]$w; height = [int]$h; bytes = [long](Get-Item $full).Length; process = $p.ProcessName; windowTitle = $p.MainWindowTitle }) -Compress`);
      if (raw === 'NOT_FOUND') return fail(`tidak ada window dengan judul mengandung "${title}"`);
      if (raw === 'BAD_RECT') return fail('window tidak punya area yang bisa difoto');
      if (raw === 'BAD_EXT') return fail('save_to harus berakhiran .png');
      const d = JSON.parse(raw);
      const mb = d.bytes / 1024 / 1024;
      return ok(`window shot: ${d.width}x${d.height} -> ${d.path} (${mb.toFixed(2)} MB)  [${d.process}: ${d.windowTitle}]`);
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
    'system_info',
    {
      title: 'System info',
      description: 'Ringkasan mesin: OS, CPU, RAM, GPU, uptime + waktu boot. Buat cek spesifikasi/kondisi cepat tanpa buka Settings atau Task Manager.',
      inputSchema: z.object({})
    },
    async () => {
      const raw = await ps(`
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name })
ConvertTo-Json -InputObject ([pscustomobject]@{
  os = $os.Caption
  osVersion = "$($os.Version) build $($os.BuildNumber)"
  cpu = "$($cpu.Name)".Trim()
  cores = [int]$cpu.NumberOfCores
  threads = [int]$cpu.NumberOfLogicalProcessors
  ramTotalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
  ramFreeGB = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
  gpus = $gpus
  bootTime = $os.LastBootUpTime.ToString('s')
}) -Compress`);
      const d = JSON.parse(raw);
      const boot = new Date(d.bootTime);
      const upH = Math.max(0, Math.floor((Date.now() - boot.getTime()) / 3600000));
      const lines = [
        `OS: ${d.os} (${d.osVersion})`,
        `CPU: ${d.cpu} (${d.cores}C/${d.threads}T)`,
        `RAM: ${d.ramTotalGB} GB (free ${d.ramFreeGB} GB)`,
        `GPU: ${d.gpus.length ? d.gpus.join(', ') : '(tidak terdeteksi)'}`,
        `uptime: ${Math.floor(upH / 24)}d ${upH % 24}h (boot ${d.bootTime.replace('T', ' ')})`
      ];
      return ok(lines.join('\n'));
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
    'list_windows',
    {
      title: 'List open windows',
      description: 'Daftar window yang lagi terbuka (pid, proses, judul), buat cek window mana yang mau di-focus. Opsional filter substring judul (case-insensitive).',
      inputSchema: z.object({
        title: z.string().optional().describe('Filter substring judul window (case-insensitive)')
      })
    },
    async ({ title }) => {
      const raw = await ps(`
${title ? psVar('needle', title) : '$needle = $null'}
$wins = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | Sort-Object ProcessName)
if ($needle) { $wins = @($wins | Where-Object { $_.MainWindowTitle -like "*$needle*" }) }
$out = @($wins | ForEach-Object { [pscustomobject]@{ pid = [int]$_.Id; process = $_.ProcessName; title = $_.MainWindowTitle } })
ConvertTo-Json -InputObject $out -Compress`);
      const parsed = JSON.parse(raw || '[]');
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      if (rows.length === 0) return ok(title ? `(tidak ada window dengan judul mengandung "${title}")` : '(tidak ada window terbuka)');
      return ok(rows.map((r) => `${String(r.pid).padStart(7)}  ${r.process}: ${r.title}`).join('\n'));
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

  server.registerTool(
    'top_processes',
    {
      title: 'Top processes by memory',
      description: 'Daftar proses paling boros memori (working set) urut dari terbesar — cek cepat saat PC lemot, sebelum memutuskan kill_process.',
      inputSchema: z.object({
        count: z.number().int().min(1).max(50).optional().describe('Jumlah baris (default 10, maks 50)')
      })
    },
    async ({ count }) => {
      const n = count ?? 10;
      const raw = await ps(`
$out = @(Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First ${n} | ForEach-Object { [pscustomobject]@{ pid = [int]$_.Id; process = $_.ProcessName; memMB = [math]::Round($_.WorkingSet64 / 1MB, 1) } })
ConvertTo-Json -InputObject $out -Compress`);
      const parsed = JSON.parse(raw || '[]');
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      if (rows.length === 0) return ok('(tidak ada proses)');
      return ok(rows.map((r) => `${String(r.memMB).padStart(8)} MB  ${String(r.pid).padStart(6)}  ${r.process}`).join('\n'));
    }
  );

  return server;
}

serveStdio(createServer);
console.error(`${APP_ID} running on stdio`);
