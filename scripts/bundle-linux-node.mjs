// electron-builder afterPack hook: puts Node beside the Linux app to run the server (see desktop/server-runtime.mjs).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = 'v24.18.0';
// From https://nodejs.org/dist/v24.18.0/SHASUMS256.txt; change both together.
const SHA256 = {
  x64: '55aa7153f9d88f28d765fcdad5ae6945b5c0f98a36881703817e4c450fa76742',
  arm64: '58c9520501f6ae2b52d5b210444e24b9d0c029a58c5011b797bc1fe7105886f6',
};
// electron-builder's Arch enum.
const ARCH = { 1: 'x64', 3: 'arm64' };
const cache = join(dirname(dirname(fileURLToPath(import.meta.url))), 'node_modules', '.cache', 'imprint-node');

const matches = (bytes, arch) => createHash('sha256').update(bytes).digest('hex') === SHA256[arch];

async function archive(name, arch) {
  const path = join(cache, `${name}.tar.xz`);
  const kept = await readFile(path).catch(() => null);
  if (kept && matches(kept, arch)) return path;
  const response = await fetch(`https://nodejs.org/dist/${VERSION}/${name}.tar.xz`, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`Could not download Node ${VERSION}: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!matches(bytes, arch)) throw new Error(`The Node ${VERSION} download does not match its published checksum.`);
  await mkdir(cache, { recursive: true });
  await writeFile(`${path}.tmp`, bytes);
  await rename(`${path}.tmp`, path);
  return path;
}

export default async function bundleLinuxNode({ electronPlatformName, arch: archId, appOutDir }) {
  if (electronPlatformName !== 'linux') return;
  const arch = ARCH[archId];
  if (!arch) throw new Error('Imprint for Linux is built for x64 and arm64 only.');
  const name = `node-${VERSION}-linux-${arch}`;
  const source = await archive(name, arch);
  const unpacked = await mkdtemp(join(tmpdir(), 'imprint-node-'));
  try {
    execFileSync('tar', ['-xJf', source, '-C', unpacked, `${name}/bin/node`, `${name}/LICENSE`]);
    const target = join(appOutDir, 'resources', 'node');
    await mkdir(target, { recursive: true });
    await copyFile(join(unpacked, name, 'bin', 'node'), join(target, 'node'));
    await copyFile(join(unpacked, name, 'LICENSE'), join(target, 'LICENSE'));
    await chmod(join(target, 'node'), 0o755);
  } finally { await rm(unpacked, { recursive: true, force: true }); }
}
