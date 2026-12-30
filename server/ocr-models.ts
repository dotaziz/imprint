import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const OCR_MODEL = 'PP-OCRv5 mobile';
const HOST = 'https://huggingface.co/PaddlePaddle';
const DETECTOR = `${HOST}/PP-OCRv5_mobile_det_onnx/resolve/e6f4fa85f00e168c862bc462aebca69eef9b3d3d`;
const READER = `${HOST}/latin_PP-OCRv5_mobile_rec_onnx/resolve/89d3a50e2c27e2e7cceeab0e944c25c807d5db4f`;
const DOWNLOAD_MS = 10 * 60_000;

/** About 13 MB in all, pinned to one commit and checked by hash. */
const FILES = [
  { name: 'det.onnx', url: `${DETECTOR}/inference.onnx`, sha256: 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d' },
  { name: 'rec.onnx', url: `${READER}/inference.onnx`, sha256: '7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498' },
  { name: 'rec.yml', url: `${READER}/inference.yml`, sha256: '0bbe984570f597af3638e50bdf2e8276f3ab26a61966096538b3b0d1849f5c84' },
];

/** Downloads what is missing and returns the directory. A file appears under its name only once it is complete and verified. */
export async function ocrModel(cacheDir: string): Promise<string> {
  const directory = join(cacheDir, 'pp-ocrv5');
  await mkdir(directory, { recursive: true });
  await Promise.all(FILES.filter(file => !existsSync(join(directory, file.name))).map(async file => {
    const response = await fetch(file.url, { signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!response.ok) throw new Error(`The text reader could not be downloaded (${response.status}).`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error('The text reader download was damaged.');
    const partial = join(directory, `${file.name}.${randomUUID()}.part`);
    try { await writeFile(partial, bytes); await rename(partial, join(directory, file.name)); }
    finally { await rm(partial, { force: true }); }
  }));
  return directory;
}
