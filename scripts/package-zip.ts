import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const FILES = [
  'LICENSE',
  'THIRD_PARTY_NOTICES.txt',
  'package.json',
  'panel/icon.svg',
  'panel/index.html',
  'panel/main.css',
  'panel/main.js',
  'service/main.js',
] as const;

function buildZip(entries: readonly { path: string; bytes: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { path, bytes } of entries) {
    const name = Buffer.from(path, 'utf8');
    const checksum = crc32(bytes) >>> 0;
    const deflated = deflateRawSync(bytes, { level: 9 });
    const method = deflated.length < bytes.length ? 8 : 0;
    const payload = method === 8 ? deflated : bytes;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + payload.length;
  }
  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDir, end]);
}

const pkg = JSON.parse(await readFile('package.json', 'utf8')) as {
  name: string; version: string; description: string; license: string; type: string; engines: unknown; openchamber: unknown;
};
const entries: { path: string; bytes: Buffer }[] = [];
for (const path of FILES) {
  const bytes = path === 'package.json'
    ? Buffer.from(`${JSON.stringify({ name: pkg.name, version: pkg.version, description: pkg.description, license: pkg.license, type: pkg.type, engines: pkg.engines, openchamber: pkg.openchamber }, null, 2)}\n`)
    : await readFile(path);
  entries.push({ path, bytes });
}

await mkdir('dist', { recursive: true });
const out = resolve('dist', `openchamber-kubernetes-v${pkg.version}.zip`);
const zip = buildZip(entries);
await writeFile(out, zip);
console.log(`Packaged ${out} (${zip.length} bytes, ${entries.length} entries)`);
