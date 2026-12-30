import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

export const VOICE_MODEL = 'dkaraush/tinyasr';
const COMMIT = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84';
const DOWNLOAD_MS = 15 * 60_000;

/** Pinned to one commit and checked by hash, because the engine is code that runs here. */
const FILES = [
  { name: 'tinyasr.wasm', source: 'web/tinyasr-relaxed.wasm', bytes: 881_201, sha256: '02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d' },
  { name: 'silero_vad.onnx', source: 'models/silero_vad.onnx.gz', bytes: 1_936_861, sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13' },
  { name: 'en.tzf', source: 'models/en-ru-uk.tzf.gz', bytes: 33_400_935, sha256: '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53' },
  { name: 'fr.tzf', source: 'models/fr-de.tzf.gz', bytes: 32_274_593, sha256: 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226' },
];

export const voiceModelDir = (cacheDir: string) => join(cacheDir, 'tinyasr', COMMIT.slice(0, 12));
export const voiceModelReady = (cacheDir: string) => FILES.every(file => existsSync(join(voiceModelDir(cacheDir), file.name)));

/** Downloads what is missing (about 70 MB in all). A file appears under its name only once it is complete and verified. */
export async function downloadVoiceModel(cacheDir: string, onProgress?: (received: number, total: number) => void): Promise<void> {
  const directory = voiceModelDir(cacheDir);
  await mkdir(directory, { recursive: true });
  const missing = FILES.filter(file => !existsSync(join(directory, file.name)));
  const total = missing.reduce((sum, file) => sum + file.bytes, 0);
  let received = 0;
  await Promise.all(missing.map(async file => {
    const response = await fetch(`https://raw.githubusercontent.com/${VOICE_MODEL}/${COMMIT}/${file.source}`, { signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!response.ok || !response.body) throw new Error(`The voice model could not be downloaded (${response.status}).`);
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body) {
      chunks.push(chunk);
      received += chunk.length;
      onProgress?.(received, total);
    }
    const bytes = Buffer.concat(chunks);
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error('The voice model download was damaged. Try again.');
    const partial = join(directory, `${file.name}.${randomUUID()}.part`);
    try {
      await writeFile(partial, file.source.endsWith('.gz') ? await promisify(gunzip)(bytes) : bytes);
      await rename(partial, join(directory, file.name));
    } finally { await rm(partial, { force: true }); }
  }));
}
