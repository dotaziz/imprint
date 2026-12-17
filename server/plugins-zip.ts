import { inflateRawSync } from 'node:zlib';

export class ZipError extends Error {}

/**
 * Reads only the named files from a .zip, beside its manifest.json at the root or in a top folder. Everything else in the archive is ignored,
 * so no archive path ever reaches the file system. Stored and deflated entries only; no zip64 or encryption.
 */
export function readZipFiles(zip: Buffer, names: readonly string[], maxBytes: number): Map<string, Buffer> {
  const end = findEnd(zip);
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  if (count > 500) throw new ZipError('The .zip holds too many files.');
  const entries: { name: string; method: number; flags: number; size: number; compressed: number; local: number }[] = [];
  for (let i = 0; i < count; i++) {
    if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== 0x02014b50) throw new ZipError('The .zip is damaged.');
    const nameLength = zip.readUInt16LE(offset + 28), extra = zip.readUInt16LE(offset + 30), comment = zip.readUInt16LE(offset + 32);
    entries.push({ name: zip.toString('utf8', offset + 46, offset + 46 + nameLength), flags: zip.readUInt16LE(offset + 8), method: zip.readUInt16LE(offset + 10),
      compressed: zip.readUInt32LE(offset + 20), size: zip.readUInt32LE(offset + 24), local: zip.readUInt32LE(offset + 42) });
    offset += 46 + nameLength + extra + comment;
  }
  const files = entries.filter(entry => !entry.name.endsWith('/'));
  const manifests = files.map(entry => entry.name).filter(name => /^(?:[^/]+\/)?manifest\.json$/.test(name)).sort((a, b) => a.length - b.length);
  const prefix = manifests[0]?.slice(0, -'manifest.json'.length) ?? '';
  const result = new Map<string, Buffer>();
  let total = 0;
  for (const name of names) {
    const entry = files.find(file => file.name === prefix + name);
    if (!entry) continue;
    if (entry.flags & 1) throw new ZipError('Encrypted .zip files are not supported.');
    if (entry.method !== 0 && entry.method !== 8) throw new ZipError('The .zip uses an unsupported compression.');
    total += entry.size;
    if (total > maxBytes) throw new ZipError('The plugin is too large.');
    if (entry.local + 30 > zip.length || zip.readUInt32LE(entry.local) !== 0x04034b50) throw new ZipError('The .zip is damaged.');
    const start = entry.local + 30 + zip.readUInt16LE(entry.local + 26) + zip.readUInt16LE(entry.local + 28);
    const raw = zip.subarray(start, start + entry.compressed);
    if (raw.length !== entry.compressed) throw new ZipError('The .zip is damaged.');
    let data: Buffer;
    try { data = entry.method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: entry.size || 1 }); }
    catch { throw new ZipError('The .zip is damaged.'); }
    if (data.length !== entry.size) throw new ZipError('The .zip is damaged.');
    result.set(name, data);
  }
  return result;
}

function findEnd(zip: Buffer) {
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) if (zip.readUInt32LE(i) === 0x06054b50) return i;
  throw new ZipError('This is not a .zip file.');
}
