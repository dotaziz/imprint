/** Bytes on this computer. `work` is photos and recordings kept with answers; `search` is the local embeddings; `models` are downloaded local models. */
export interface StorageUsage { books: number; work: number; search: number; models: number; total: number }
export interface BackupResult { name: string; createdAt: string }
export interface ReindexResult { documents: number; learnings: number }
export interface Licence { name: string; version: string; licence: string }
export interface AboutInfo { version: string; licence: string; dependencies: Licence[] }

/** API contract
 * GET  /api/data/storage → StorageUsage
 * POST /api/data/backup  → BackupResult (409 while one is running)
 * POST /api/data/reindex → ReindexResult (503 without a local index)
 * GET  /api/data/about   → AboutInfo
 * GET  /api/export       → everything, as JSON (existing)
 */
