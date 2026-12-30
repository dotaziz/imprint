import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import type { AboutInfo, BackupResult, Licence, ReindexResult, StorageUsage } from '../shared/data.js';
import type { LibraryStore } from './library-contracts.js';
import type { SearchService } from './search-service.js';
import { EMBEDDING_MODEL } from './search-embedder.js';
import { OCR_MODEL } from './ocr-models.js';
import { VOICE_MODEL } from './voice-models.js';

export class DataError extends Error { constructor(public status: number, message: string) { super(message); } }

type Paths = { dbPath: string; modelPath: string; backupDir: string; backupScript?: string; root?: string };
type Search = Pick<SearchService, 'reindex' | 'indexLearning'>;
type Library = Pick<LibraryStore, 'readLibrary' | 'readLearnings'>;

const here = dirname(fileURLToPath(import.meta.url));
/** Installed by the local models rather than listed in package.json. */
const RUNTIMES = ['onnxruntime-node', 'onnxruntime-web'];
/** Code shipped inside another package, and the local models Imprint downloads. */
const INCLUDED: Licence[] = [
  { name: 'zip.js', version: 'in foliate-js', licence: 'BSD-3-Clause' },
  { name: 'fflate', version: 'in foliate-js', licence: 'MIT' },
  { name: 'BGE small (search model)', version: EMBEDDING_MODEL, licence: 'MIT' },
  { name: 'TinyASR (voice model)', version: VOICE_MODEL, licence: 'Apache-2.0' },
  { name: 'PP-OCRv5 (scanned page model)', version: OCR_MODEL, licence: 'Apache-2.0' },
  { name: 'Silero VAD', version: 'in TinyASR', licence: 'MIT' },
];

function findRoot(from: string): string | undefined {
  for (let directory = from; ; directory = dirname(directory)) {
    const manifest = join(directory, 'package.json');
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === 'imprint') return directory;
    if (dirname(directory) === directory) return undefined;
  }
}

function sizeOf(path: string): number {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.size;
  return readdirSync(path, { withFileTypes: true }).reduce((sum, entry) => entry.isSymbolicLink() ? sum : sum + sizeOf(join(path, entry.name)), 0);
}

const lastLine = (text: string) => text.trim().split('\n').reverse().find(line => /^\w*Error: /.test(line))?.replace(/^\w*Error: /, '');

export class DataService {
  private backingUp = false;
  private readonly root: string | undefined;
  private readonly backupScript: string | undefined;

  constructor(private readonly db: DatabaseSync, private readonly paths: Paths, private readonly library: Library, private readonly search?: Search) {
    this.root = paths.root ?? findRoot(here);
    this.backupScript = paths.backupScript ?? [join(here, 'backup.mjs'), this.root && join(this.root, 'scripts', 'backup.mjs')].find(path => path && existsSync(path)) ?? undefined;
  }

  private sum(table: string, expression: string): number {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) return 0;
    return Number((this.db.prepare(`SELECT COALESCE(SUM(${expression}), 0) AS bytes FROM ${table}`).get() as { bytes: number | bigint }).bytes);
  }

  storage(): StorageUsage {
    const database = ['', '-wal', '-shm'].reduce((sum, suffix) => sum + sizeOf(this.paths.dbPath + suffix), 0);
    const models = sizeOf(this.paths.modelPath);
    return {
      books: this.sum('library_files', 'size'),
      work: this.sum('snapshots', 'length(data)') + this.sum('voice_recordings', 'length(audio)'),
      search: this.sum('search_chunks', 'length(embedding)'),
      models, total: database + models,
    };
  }

  async backup(): Promise<BackupResult> {
    if (!this.backupScript) throw new DataError(503, 'Backups are not available in this build.');
    if (this.backingUp) throw new DataError(409, 'A backup is already running.');
    this.backingUp = true;
    try {
      const output = await new Promise<string>((resolve, reject) => execFile(process.execPath, [this.backupScript!], {
        env: { ...process.env, IMPRINT_DB_PATH: this.paths.dbPath, IMPRINT_BACKUP_DIR: this.paths.backupDir }, timeout: 300_000, maxBuffer: 1_000_000,
      }, (error, stdout, stderr) => error ? reject(new DataError(500, lastLine(stderr) ?? 'The backup could not finish.')) : resolve(stdout)));
      const destination = output.trim().split('\n').at(-1)?.split(': ').at(-1) ?? '';
      return { name: basename(destination), createdAt: new Date().toISOString() };
    } finally { this.backingUp = false; }
  }

  reindex(): ReindexResult {
    if (!this.search) throw new DataError(503, 'Search is not available in this build.');
    const ready = this.library.readLibrary().documents.filter(document => document.status === 'ready');
    let learnings = 0;
    for (const document of ready) {
      this.search.reindex(document.id);
      for (const learning of this.library.readLearnings({ documentId: document.id })) {
        if (learning.status !== 'ready') continue;
        this.search.indexLearning(learning);
        learnings++;
      }
    }
    return { documents: ready.length, learnings };
  }

  about(): AboutInfo {
    const manifest = this.root ? JSON.parse(readFileSync(join(this.root, 'package.json'), 'utf8')) as { version: string; license?: string; dependencies?: Record<string, string> } : { version: '0.0.0' };
    const licence = manifest.license ?? '';
    const installed = (name: string): Licence[] => {
      const path = this.root && join(this.root, 'node_modules', name, 'package.json');
      if (!path || !existsSync(path)) return [];
      const dependency = JSON.parse(readFileSync(path, 'utf8')) as { version?: string; license?: string | { type?: string } };
      const value = typeof dependency.license === 'string' ? dependency.license : dependency.license?.type;
      return [{ name, version: dependency.version ?? '', licence: !value ? 'Unknown' : value.startsWith('SEE LICENSE') ? 'Custom' : value }];
    };
    const dependencies = [...Object.keys(manifest.dependencies ?? {}), ...RUNTIMES].flatMap(installed);
    return { version: manifest.version, licence, dependencies: [...dependencies, ...INCLUDED] };
  }
}
