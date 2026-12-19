// Smoke test e2e: spawn server lewat stdio, panggil semua tool, verifikasi hasil.
// Jalankan: npm run smoke
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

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
assert.deepEqual(names, ['clipboard_read', 'clipboard_write', 'disk_usage', 'kill_port', 'list_ports', 'notify']);
console.log('tools:', names.join(', '));

const original = (await client.callTool({ name: 'clipboard_read', arguments: {} })).content[0].text;
const weird = 'uji "quote" \'single\' baris2\nunicode: \u65e5\u672c\u8a9e \u2713';
await client.callTool({ name: 'clipboard_write', arguments: { text: weird } });
const read = (await client.callTool({ name: 'clipboard_read', arguments: {} })).content[0].text;
assert.equal(read, weird, 'clipboard roundtrip harus persis sama');
await client.callTool({ name: 'clipboard_write', arguments: { text: original === '(clipboard kosong)' ? '' : original } });
console.log('clipboard roundtrip ok (clipboard asli dikembalikan)');

const ports = (await client.callTool({ name: 'list_ports', arguments: {} })).content[0].text;
assert.match(ports, /\d+\s+\S+ \(pid \d+\)/, 'list_ports harus menemukan minimal satu listener (mis. RDP/9router)');
console.log('list_ports ok, contoh:\n' + ports.split('\n').slice(0, 5).join('\n'));

const disk = (await client.callTool({ name: 'disk_usage', arguments: {} })).content[0].text;
assert.match(disk, /[A-Z]:\s+\d/, 'disk_usage harus menampilkan minimal satu drive');
console.log('disk_usage ok:\n' + disk);

const notify = await client.callTool({ name: 'notify', arguments: { title: 'mcp-winutils', message: 'Smoke test lolos' } });
assert.equal(notify.content[0].text, 'notified: mcp-winutils');
console.log('notify ok \u2014 toast harusnya muncul di pojok kanan bawah layar');

await client.close();
console.log('SMOKE OK');
