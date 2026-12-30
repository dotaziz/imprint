import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import type { AssessmentData } from '../shared/assessments.js';
import { assessmentDataSchema } from './assessment-schema.js';
import type { AppState, Exercise } from '../shared/types.js';
import type { LearnerMemory, LearningData, LearningLesson } from '../shared/learning.js';
import type { DocumentAnnotation, DocumentRevision, LibraryCourse, LibraryDocument, LibraryMark, LibraryWorkspace, OrganizeProposal } from '../shared/library.js';
import type { Learning } from '../shared/learnings.js';
import type { FreeRecall, PracticeAttempt, PracticeConcept, PracticeItem, SessionPlan, WeeklyEntry } from '../shared/practice.js';
import type { LibraryStore, LibraryTx } from './library-contracts.js';
import type { PersonalizationMetadata, PersonalizationRevision } from '../shared/personalization.js';
import { exercises, modules } from '../shared/curriculum.js';
import { stateSchema, validateImage } from './schema.js';
import { assertLosslessJson, learningDataSchema, learningEventSchema, learningRunSchema, mainMessageSchema, MAX_LEARNING_JSON_BYTES } from './learning-schema.js';
import {
  ATTEMPT_GRADING_FIELDS, documentAnnotationSchema, freeRecallSchema, learningSchema, LIBRARY_MIME_TYPES, libraryCourseSchema, libraryDocumentSchema, libraryMarkSchema, libraryPagesSchema,
  libraryWorkspaceSchema, MAX_LIBRARY_FILE_BYTES, organizeProposalSchema, practiceAttemptSchema, practiceConceptSchema, practiceItemSchema, sessionPlanSchema, weeklyEntrySchema,
} from './library-schema.js';
import { originalPrimerHashes } from './original-primer-hashes.js';
import { repairLessonOrigins } from './learning-repairs.js';
import { modelSelectionSchema } from './model-settings-schema.js';
import type { ModelSelection } from '../shared/model-settings.js';

const SCHEMA_VERSION = 6;
export const ORIGINAL_CURRICULUM_ID = 'original-prepa';

export interface LessonRevision { lesson: LearningLesson; exercises: Exercise[]; savedAt: string; }

export function defaultLearning(state: AppState, learnerId = 'local'): LearningData {
  const now = new Date().toISOString();
  const lessons: LearningLesson[] = modules.map(module => ({
    ...structuredClone(module), curriculumId: ORIGINAL_CURRICULUM_ID, status: 'ready', revision: 1,
    exerciseIds: [...module.exerciseIds, ...state.generatedExercises.filter(exercise => exercise.moduleId === module.id).map(exercise => exercise.id)],
  }));
  return {
    learnerId,
    curricula: [{
      id: ORIGINAL_CURRICULUM_ID, learnerId, title: 'French prépa mathematics and physics',
      description: 'The original foundation-to-prépa course.', topic: 'Mathematics and physics',
      level: 'Foundations to French classes préparatoires', goal: state.profile.goal,
      lessonIds: lessons.map(lesson => lesson.id), source: 'original', createdAt: now, updatedAt: now,
    }],
    lessons, exercises: structuredClone([...exercises, ...state.generatedExercises]),
    messages: [], proposals: [], materials: [], runs: [], events: [], context: [], contextTokens: 0,
    // Existing reflections remain available as evidence; the new background
    // pipeline starts with new work rather than generating an unsolicited backlog.
    reviewedEvidenceIds: state.reflections.map(reflection => reflection.id),
    memory: {
      content: `# Learner profile\n\nName: ${state.profile.name}\nPreferred language: ${state.profile.language}\nGoal: ${state.profile.goal}\nPreferred session length: ${state.profile.sessionMinutes} minutes\n\nThese are saved profile settings. Knowledge and mastery should be established from learning evidence.`,
      revision: 1, updatedAt: now, updatedBy: 'user',
    },
  };
}

export const defaultState = (): AppState => ({
  profile: { name: 'Learner', language: 'en', sessionMinutes: 25, goal: 'Explore a subject and develop lasting understanding.' },
  progress: {}, sessions: [], generatedExercises: [], plan: null,
  reflections: [], dailyReviews: [], exercisePages: [], lessonSessions: [],
});

type JsonRow = { payload: string };
type StoredRow = { id: string; ordinal: number; payload: string };
type RowKey = 'messages' | 'runs' | 'events';
type LearningCore = Omit<LearningData, RowKey>;
type StoredLearning = { core: string; rows: Record<RowKey, StoredRow[]> };
type Item = Record<string, unknown>;

const rowKeys: RowKey[] = ['messages', 'runs', 'events'];
const learningRows: Record<RowKey, { table: string; column: string; value: (item: Item) => unknown; schema: { parse(value: unknown): unknown }; max: number; json?: (item: Item) => unknown }> = {
  messages: { table: 'learning_messages', column: 'run_id', value: item => item.runId ?? null, schema: mainMessageSchema, max: 100000 },
  runs: { table: 'learning_runs', column: 'status', value: item => item.status, schema: learningRunSchema, max: 100000, json: item => item.context ?? [] },
  events: { table: 'learning_events', column: 'run_id', value: item => item.runId, schema: learningEventSchema, max: 200000, json: item => [item.data] },
};

function splitLearning(data: LearningData): { core: LearningCore; rows: Record<RowKey, Item[]> } {
  const { messages, runs, events, ...core } = data;
  return { core, rows: { messages, runs, events } as unknown as Record<RowKey, Item[]> };
}

const json = <T>(rows: unknown[]): T[] => (rows as JsonRow[]).map(row => JSON.parse(row.payload) as T);
const gradingFree = (attempt: unknown) => {
  const copy = JSON.parse(JSON.stringify(attempt)) as Item;
  for (const field of ATTEMPT_GRADING_FIELDS) delete copy[field];
  return copy;
};

export class StateStore {
  /** Shared with the search index, which creates and owns its own tables. */
  readonly db: DatabaseSync;
  private inUpdate = false;
  private readonly statements = new Map<string, StatementSync>();
  private learningCache: { version: number; stored: StoredLearning } | null = null;
  readonly learnerId: string;
  readonly dbPath: string;

  constructor(dbPath: string, options: { legacyPath?: string; learnerId?: string } = {}) {
    this.dbPath = dbPath;
    this.learnerId = options.learnerId ?? 'local';
    if (!this.learnerId || this.learnerId.length > 120) throw new Error('Invalid learner identity.');
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    const newDatabase = !existsSync(dbPath);
    this.db = new DatabaseSync(dbPath, { allowExtension: true });
    try {
      if (newDatabase) chmodSync(dbPath, 0o600);
      this.db.exec('PRAGMA busy_timeout = 5000');
      this.db.exec('PRAGMA journal_mode = WAL');
      this.initialize(options.legacyPath);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private transaction<T>(work: () => T, readOnly = false): T {
    this.db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private initialize(legacyPath?: string): void {
    this.transaction(() => {
      const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
      if (tables.length) {
        if (!tables.some(row => row.name === 'metadata')) throw new Error('Unrecognized state database schema.');
        const version = this.db.prepare("SELECT value FROM metadata WHERE key = 'schema_version'").get() as { value?: string } | undefined;
        if (!['1', '2', '3', '4', '5', String(SCHEMA_VERSION)].includes(version?.value ?? '')) {
          throw new Error(`Unsupported state database schema version: ${version?.value ?? 'missing'}.`);
        }
        if (version?.value === '1') {
          this.db.exec('CREATE TABLE exercise_pages (id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, payload TEXT NOT NULL)');
        }
        if (version?.value === '1' || version?.value === '2') {
          this.db.exec('CREATE TABLE lesson_sessions (id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, payload TEXT NOT NULL)');
        }
        if (!this.db.prepare('SELECT 1 FROM profile WHERE id = 1').get()) throw new Error('State database is missing its profile.');
        if (version?.value !== String(SCHEMA_VERSION)) {
          this.db.exec("UPDATE profile SET payload = json_remove(payload, '$.sessionsPerWeek') WHERE json_type(payload, '$.sessionsPerWeek') IS NOT NULL");
        }
        this.initializeLearning();
        this.learningCache = null;
        this.db.prepare("UPDATE metadata SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION));
        return;
      }

      let initial = defaultState();
      if (legacyPath && existsSync(legacyPath)) {
        let legacy: unknown;
        try {
          legacy = JSON.parse(readFileSync(legacyPath, 'utf8'));
        } catch (error) {
          throw new Error(`Cannot parse legacy state at ${legacyPath}. Original left untouched.`, { cause: error });
        }
        if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) throw new Error('Legacy state must be an object. Original left untouched.');
        const normalized: Record<string, unknown> = { ...legacy, reflections: (legacy as Record<string, unknown>).reflections ?? [], dailyReviews: (legacy as Record<string, unknown>).dailyReviews ?? [], exercisePages: (legacy as Record<string, unknown>).exercisePages ?? [] };
        if (normalized.profile && typeof normalized.profile === 'object' && !Array.isArray(normalized.profile)) {
          const { sessionsPerWeek: _retired, ...profile } = normalized.profile as Record<string, unknown>;
          normalized.profile = profile;
        }
        try {
          initial = stateSchema.parse(normalized) as AppState;
        } catch (error) {
          throw new Error(`Invalid legacy state at ${legacyPath}. Original left untouched.`, { cause: error });
        }
        try {
          copyFileSync(legacyPath, `${legacyPath}.backup`, constants.COPYFILE_EXCL);
          chmodSync(`${legacyPath}.backup`, 0o600);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          if (!readFileSync(legacyPath).equals(readFileSync(`${legacyPath}.backup`))) {
            throw new Error(`Legacy backup at ${legacyPath}.backup differs from the source. Migration stopped.`);
          }
        }
      }

      this.db.exec(`
        CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE profile (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL);
        CREATE TABLE progress (exercise_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE generated_exercises (id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE plan (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL);
        CREATE TABLE reflections (id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE daily_reviews (id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE exercise_pages (id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE lesson_sessions (id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE snapshots (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, mime_type TEXT NOT NULL, data BLOB NOT NULL);
      `);
      this.db.prepare("INSERT INTO metadata (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
      this.writeState(stateSchema.parse(initial) as AppState);
      this.initializeLearning();
      this.learningCache = null;
    });
  }

  private sql(query: string): StatementSync {
    let statement = this.statements.get(query);
    if (!statement) this.statements.set(query, statement = this.db.prepare(query));
    return statement;
  }

  private initializeLearning(): void {
    // Additive migration: no legacy entity or snapshot is rewritten.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS assessment_state (learner_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS learning_state (learner_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS model_settings (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS learning_lesson_revisions (
        learner_id TEXT NOT NULL, lesson_id TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (learner_id, lesson_id, revision)
      );
      CREATE TABLE IF NOT EXISTS learning_memory_revisions (
        learner_id TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (learner_id, revision)
      );
      CREATE TABLE IF NOT EXISTS personalization_metadata (
        learner_id TEXT PRIMARY KEY, payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS personalization_revisions (
        learner_id TEXT NOT NULL, path TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (learner_id, path, revision)
      );
      CREATE TABLE IF NOT EXISTS learning_messages (learner_id TEXT NOT NULL, id TEXT NOT NULL, ordinal INTEGER NOT NULL, run_id TEXT, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS learning_messages_order ON learning_messages (learner_id, ordinal);
      CREATE TABLE IF NOT EXISTS learning_runs (learner_id TEXT NOT NULL, id TEXT NOT NULL, ordinal INTEGER NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS learning_runs_order ON learning_runs (learner_id, ordinal);
      CREATE TABLE IF NOT EXISTS learning_events (learner_id TEXT NOT NULL, id TEXT NOT NULL, ordinal INTEGER NOT NULL, run_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS learning_events_order ON learning_events (learner_id, ordinal);
      CREATE INDEX IF NOT EXISTS learning_events_run ON learning_events (learner_id, run_id);
    `);
    this.initializeLibrary();
    const row = this.sql('SELECT payload FROM learning_state WHERE learner_id = ?').get(this.learnerId) as JsonRow | undefined;
    if (!row) {
      for (const key of rowKeys) this.sql(`DELETE FROM ${learningRows[key].table} WHERE learner_id = ?`).run(this.learnerId);
      this.writeCore(splitLearning(learningDataSchema.parse(defaultLearning(this.loadState(), this.learnerId)) as LearningData).core, null);
      return;
    }
    const stored = JSON.parse(row.payload) as Item;
    if (rowKeys.some(key => key in stored)) this.moveLearningRows(learningDataSchema.parse(stored) as LearningData);
    const previous = this.loadLearning();
    const draft = structuredClone(previous);
    let changed = repairLessonOrigins(draft);
    for (const lesson of draft.lessons) {
      const bundled = modules.find(module => module.id === lesson.id);
      if (lesson.curriculumId !== ORIGINAL_CURRICULUM_ID || lesson.status !== 'ready' || !bundled || lesson.primer === bundled.primer) continue;
      const hash = createHash('sha256').update(lesson.primer).digest('hex');
      if (hash !== originalPrimerHashes[lesson.id]) continue;
      lesson.primer = bundled.primer;
      changed = true;
    }
    const before = splitLearning(previous).core;
    this.parseCore(before);
    if (changed) {
      // Retain prior content and metadata before applying compatible repairs.
      const after = splitLearning(draft).core;
      this.writeCore(before, null);
      this.advanceRevisions(before, after);
      this.writeCore(this.parseCore(after), before);
    }
  }

  private moveLearningRows(data: LearningData): void {
    if (data.learnerId !== this.learnerId) throw new Error('Learning state belongs to a different learner.');
    const { core, rows } = splitLearning(data);
    for (const key of rowKeys) {
      const { table, column, value } = learningRows[key];
      this.sql(`DELETE FROM ${table} WHERE learner_id = ?`).run(this.learnerId);
      const insert = this.sql(`INSERT INTO ${table} (learner_id, id, ordinal, ${column}, payload) VALUES (?, ?, ?, ?, ?)`);
      rows[key].forEach((item, ordinal) => insert.run(this.learnerId, item.id as string, ordinal, value(item) as SQLInputValue, JSON.stringify(item)));
    }
    this.sql('UPDATE learning_state SET payload = ? WHERE learner_id = ?').run(JSON.stringify(core), this.learnerId);
  }

  private loadStoredLearning(): StoredLearning {
    const version = (this.sql('PRAGMA data_version').get() as { data_version: number }).data_version;
    if (this.learningCache?.version === version) return this.learningCache.stored;
    const row = this.sql('SELECT payload FROM learning_state WHERE learner_id = ?').get(this.learnerId) as JsonRow | undefined;
    if (!row) throw new Error('Learning state is missing.');
    const rows = {} as Record<RowKey, StoredRow[]>;
    for (const key of rowKeys) {
      rows[key] = this.sql(`SELECT id, ordinal, payload FROM ${learningRows[key].table} WHERE learner_id = ? ORDER BY ordinal`).all(this.learnerId) as unknown as StoredRow[];
    }
    const stored = { core: row.payload, rows };
    this.learningCache = { version, stored };
    return stored;
  }

  private parseStoredCore(stored: StoredLearning): LearningCore {
    const core = JSON.parse(stored.core) as LearningCore;
    if (core.learnerId !== this.learnerId) throw new Error('Learning state belongs to a different learner.');
    return core;
  }

  private loadLearning(): LearningData {
    const stored = this.loadStoredLearning();
    const [messages, runs, events] = rowKeys.map(key => stored.rows[key].map(row => JSON.parse(row.payload)));
    return { ...this.parseStoredCore(stored), messages, runs, events };
  }

  /** Row collections are parsed on first access, so updates skip collections they never read. */
  private draftLearning(stored: StoredLearning): { draft: LearningData; accessed: Partial<Record<RowKey, Item[]>> } {
    const draft = this.parseStoredCore(stored) as LearningData;
    const accessed: Partial<Record<RowKey, Item[]>> = {};
    for (const key of rowKeys) {
      Object.defineProperty(draft, key, {
        enumerable: true, configurable: true,
        get: () => key in accessed ? accessed[key] : (accessed[key] = stored.rows[key].map(row => JSON.parse(row.payload) as Item)),
        set: (value: Item[]) => { accessed[key] = value; },
      });
    }
    return { draft, accessed };
  }

  private parseCore(core: LearningCore): LearningCore {
    return splitLearning(learningDataSchema.parse({ ...core, messages: [], runs: [], events: [] }) as LearningData).core;
  }

  private writeCore(core: LearningCore, previous: LearningCore | null): string {
    if (core.learnerId !== this.learnerId || core.curricula.some(curriculum => curriculum.learnerId !== this.learnerId)) {
      throw new Error('Learning state belongs to a different learner.');
    }
    const savedAt = new Date().toISOString();
    const saved = new Set(previous?.lessons.map(lesson => `${lesson.id}\0${lesson.revision}`));
    const insertRevision = this.sql('INSERT OR IGNORE INTO learning_lesson_revisions (learner_id, lesson_id, revision, payload) VALUES (?, ?, ?, ?)');
    for (const lesson of core.lessons) {
      if (saved.has(`${lesson.id}\0${lesson.revision}`)) continue;
      const revision: LessonRevision = { lesson, exercises: core.exercises.filter(exercise => lesson.exerciseIds.includes(exercise.id)), savedAt };
      insertRevision.run(this.learnerId, lesson.id, lesson.revision, JSON.stringify(revision));
    }
    this.sql('INSERT OR IGNORE INTO learning_memory_revisions (learner_id, revision, payload) VALUES (?, ?, ?)')
      .run(this.learnerId, core.memory.revision, JSON.stringify(core.memory));
    const payload = JSON.stringify(core);
    this.sql('INSERT INTO learning_state (learner_id, payload) VALUES (?, ?) ON CONFLICT(learner_id) DO UPDATE SET payload = excluded.payload')
      .run(this.learnerId, payload);
    return payload;
  }

  /** Writes only new or changed rows; surviving rows keep their ordinals unless the order changed. */
  private saveRows(key: RowKey, stored: StoredRow[], items: Item[]): StoredRow[] {
    const { table, column, value, schema, max, json } = learningRows[key];
    if (!Array.isArray(items) || items.length > max) throw new Error(`Learning ${key} must be a list of at most ${max} records.`);
    const previous = new Map(stored.map(row => [row.id, row]));
    let last = -1, appended = false, ordered = true;
    for (const item of items) {
      const old = previous.get(item?.id as string);
      if (!old) appended = true;
      else if (appended || old.ordinal <= last) { ordered = false; break; }
      else last = old.ordinal;
    }
    let next = ordered ? (stored.at(-1)?.ordinal ?? -1) + 1 : 0;
    const upsert = this.sql(`INSERT INTO ${table} (learner_id, id, ordinal, ${column}, payload) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(learner_id, id) DO UPDATE SET ordinal = excluded.ordinal, ${column} = excluded.${column}, payload = excluded.payload`);
    const seen = new Set<string>();
    const saved = items.map((item, index): StoredRow => {
      const old = previous.get(item?.id as string);
      const ordinal = !ordered ? index : old ? old.ordinal : next++;
      const unchanged = old && old.ordinal === ordinal && old.payload === JSON.stringify(item);
      const parsed = unchanged ? item : schema.parse(item) as Item;
      if (seen.has(parsed.id as string)) throw new Error(`Duplicate learning ${key} record ID.`);
      seen.add(parsed.id as string);
      if (unchanged) return old;
      if (json) assertLosslessJson(json(item));
      const payload = JSON.stringify(parsed);
      if (Buffer.byteLength(payload, 'utf8') > MAX_LEARNING_JSON_BYTES) throw new Error(`Learning ${key} record exceeds 64 MB.`);
      upsert.run(this.learnerId, parsed.id as string, ordinal, value(parsed) as SQLInputValue, payload);
      return { id: parsed.id as string, ordinal, payload };
    });
    const remove = this.sql(`DELETE FROM ${table} WHERE learner_id = ? AND id = ?`);
    for (const id of previous.keys()) if (!seen.has(id)) remove.run(this.learnerId, id);
    return saved;
  }

  private saveLearning(stored: StoredLearning, draft: LearningData, accessed: Partial<Record<RowKey, Item[]>>): StoredLearning {
    const rows = { ...stored.rows };
    for (const key of rowKeys) if (key in accessed) rows[key] = this.saveRows(key, stored.rows[key], accessed[key]!);
    const core = Object.fromEntries(Object.keys(draft).filter(key => !(rowKeys as string[]).includes(key))
      .map(key => [key, draft[key as keyof LearningCore]])) as unknown as LearningCore;
    if (JSON.stringify(core) === stored.core) return { core: stored.core, rows };
    const previous = JSON.parse(stored.core) as LearningCore;
    if (isDeepStrictEqual(previous, core)) return { core: stored.core, rows };
    this.advanceRevisions(previous, core);
    return { core: this.writeCore(this.parseCore(core), previous), rows };
  }

  private advanceRevisions(previous: LearningCore, draft: LearningCore): void {
    const content = (lesson: LearningLesson, data: LearningCore) => {
      const { status: _status, error: _error, revision: _revision, ...fields } = lesson;
      return JSON.stringify({ lesson: fields, exercises: data.exercises.filter(exercise => lesson.exerciseIds.includes(exercise.id)) });
    };
    for (const lesson of draft.lessons) {
      const old = previous.lessons.find(item => item.id === lesson.id);
      if (!old) continue;
      if (lesson.revision < old.revision) throw new Error('Lesson revision cannot move backwards.');
      if (content(old, previous) !== content(lesson, draft)) lesson.revision = Math.max(lesson.revision, old.revision + 1);
    }
    if (draft.memory.revision < previous.memory.revision) throw new Error('Memory revision cannot move backwards.');
    if (draft.memory.content !== previous.memory.content) draft.memory.revision = Math.max(draft.memory.revision, previous.memory.revision + 1);
  }

  private loadAssessments(): AssessmentData {
    const row = this.db.prepare('SELECT payload FROM assessment_state WHERE learner_id = ?').get(this.learnerId) as JsonRow | undefined;
    return assessmentDataSchema.parse(row ? JSON.parse(row.payload) : { assessments: [] });
  }

  async readAssessments(): Promise<AssessmentData> {
    return this.transaction(() => this.loadAssessments(), true);
  }

  async updateAssessments<T>(mutate: (draft: AssessmentData) => T): Promise<T> {
    if (this.inUpdate) throw new Error('Nested state updates are not supported.');
    return this.transaction(() => {
      this.inUpdate = true;
      try {
        const draft = this.loadAssessments();
        const result = mutate(draft);
        if (result && typeof (result as { then?: unknown }).then === 'function') throw new Error('State mutation must be synchronous.');
        const data = assessmentDataSchema.parse(draft);
        this.db.prepare('INSERT INTO assessment_state (learner_id, payload) VALUES (?, ?) ON CONFLICT(learner_id) DO UPDATE SET payload = excluded.payload')
          .run(this.learnerId, JSON.stringify(data));
        return result;
      } finally { this.inUpdate = false; }
    });
  }

  async readLearning(): Promise<LearningData> {
    return this.transaction(() => this.loadLearning(), true);
  }

  async updateLearning<T>(mutate: (draft: LearningData) => T): Promise<T> {
    if (this.inUpdate) throw new Error('Nested state updates are not supported.');
    const { result, saved } = this.transaction(() => {
      this.inUpdate = true;
      try {
        const stored = this.loadStoredLearning();
        const version = this.learningCache!.version;
        const { draft, accessed } = this.draftLearning(stored);
        const result = mutate(draft);
        if (result && typeof (result as { then?: unknown }).then === 'function') throw new Error('State mutation must be synchronous.');
        return { result, saved: { version, stored: this.saveLearning(stored, draft, accessed) } };
      } finally {
        this.inUpdate = false;
      }
    });
    this.learningCache = saved;
    return result;
  }

  async readLessonRevisions(lessonId: string): Promise<LessonRevision[]> {
    return this.transaction(() => (this.db.prepare('SELECT payload FROM learning_lesson_revisions WHERE learner_id = ? AND lesson_id = ? ORDER BY revision')
      .all(this.learnerId, lessonId) as unknown as JsonRow[]).map(row => JSON.parse(row.payload) as LessonRevision), true);
  }

  async readMemoryRevisions(): Promise<LearnerMemory[]> {
    return this.transaction(() => (this.db.prepare('SELECT payload FROM learning_memory_revisions WHERE learner_id = ? ORDER BY revision')
      .all(this.learnerId) as unknown as JsonRow[]).map(row => JSON.parse(row.payload) as LearnerMemory), true);
  }

  readPersonalizationMetadata(): PersonalizationMetadata | null {
    const row = this.db.prepare('SELECT payload FROM personalization_metadata WHERE learner_id = ?').get(this.learnerId) as JsonRow | undefined;
    return row ? JSON.parse(row.payload) as PersonalizationMetadata : null;
  }

  savePersonalizationMetadata(metadata: PersonalizationMetadata): void {
    const previous = this.readPersonalizationMetadata();
    if (previous && (previous.rootPath !== metadata.rootPath || previous.workspaceId !== metadata.workspaceId)) {
      throw new Error('Personalization workspace binding cannot be changed.');
    }
    this.db.prepare('INSERT INTO personalization_metadata (learner_id, payload) VALUES (?, ?) ON CONFLICT(learner_id) DO UPDATE SET payload = excluded.payload')
      .run(this.learnerId, JSON.stringify(metadata));
  }

  readPersonalizationRevisions(path: string, offset = 0, limit = 50): PersonalizationRevision[] {
    return (this.db.prepare('SELECT payload FROM personalization_revisions WHERE learner_id = ? AND path = ? ORDER BY revision DESC LIMIT ? OFFSET ?')
      .all(this.learnerId, path, limit, offset) as unknown as JsonRow[]).map(row => JSON.parse(row.payload) as PersonalizationRevision);
  }

  readPersonalizationRevision(path: string, revision: number): PersonalizationRevision | null {
    const row = this.db.prepare('SELECT payload FROM personalization_revisions WHERE learner_id = ? AND path = ? AND revision = ?')
      .get(this.learnerId, path, revision) as JsonRow | undefined;
    return row ? JSON.parse(row.payload) as PersonalizationRevision : null;
  }

  savePersonalizationRevision(revision: PersonalizationRevision): void {
    // Immutable history. Current content is always read from the Markdown files.
    this.db.prepare('INSERT INTO personalization_revisions (learner_id, path, revision, payload) VALUES (?, ?, ?, ?)')
      .run(this.learnerId, revision.path, revision.revision, JSON.stringify(revision));
  }

  private loadState(): AppState {
    const singleton = (table: 'profile' | 'plan'): unknown => {
      const row = this.db.prepare(`SELECT payload FROM ${table} WHERE id = 1`).get() as JsonRow | undefined;
      return row ? JSON.parse(row.payload) : null;
    };
    const list = (table: 'sessions' | 'generated_exercises' | 'reflections' | 'daily_reviews' | 'exercise_pages' | 'lesson_sessions'): unknown[] =>
      (this.db.prepare(`SELECT payload FROM ${table} ORDER BY ordinal`).all() as unknown as JsonRow[]).map(row => JSON.parse(row.payload));
    const progress: Record<string, unknown> = {};
    for (const row of this.db.prepare('SELECT exercise_id, payload FROM progress').all() as unknown as { exercise_id: string; payload: string }[]) {
      progress[row.exercise_id] = JSON.parse(row.payload);
    }
    return stateSchema.parse({
      profile: singleton('profile'), progress, sessions: list('sessions'),
      generatedExercises: list('generated_exercises'), plan: singleton('plan'),
      reflections: list('reflections'), dailyReviews: list('daily_reviews'), exercisePages: list('exercise_pages'), lessonSessions: list('lesson_sessions'),
    }) as AppState;
  }

  private writeState(state: AppState): void {
    const syncSingleton = (table: 'profile' | 'plan', value: unknown) => {
      const existing = this.db.prepare(`SELECT payload FROM ${table} WHERE id = 1`).get() as JsonRow | undefined;
      if (value === null) {
        if (existing) this.db.prepare(`DELETE FROM ${table} WHERE id = 1`).run();
      } else {
        const payload = JSON.stringify(value);
        if (existing?.payload !== payload) this.db.prepare(`INSERT INTO ${table} (id, payload) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload`).run(payload);
      }
    };
    syncSingleton('profile', state.profile);
    syncSingleton('plan', state.plan);

    const currentProgress = new Map((this.db.prepare('SELECT exercise_id, payload FROM progress').all() as unknown as { exercise_id: string; payload: string }[])
      .map(row => [row.exercise_id, row.payload] as const));
    const upsertProgress = this.db.prepare('INSERT INTO progress (exercise_id, payload) VALUES (?, ?) ON CONFLICT(exercise_id) DO UPDATE SET payload = excluded.payload');
    const removeProgress = this.db.prepare('DELETE FROM progress WHERE exercise_id = ?');
    for (const [id, progress] of Object.entries(state.progress)) {
      const payload = JSON.stringify(progress);
      if (currentProgress.get(id) !== payload) upsertProgress.run(id, payload);
      currentProgress.delete(id);
    }
    for (const id of currentProgress.keys()) removeProgress.run(id);

    const syncList = (table: 'sessions' | 'generated_exercises' | 'reflections' | 'daily_reviews' | 'exercise_pages' | 'lesson_sessions', values: { id: string }[]) => {
      const current = new Map((this.db.prepare(`SELECT id, ordinal, payload FROM ${table}`).all() as unknown as { id: string; ordinal: number; payload: string }[])
        .map(row => [row.id, row] as const));
      const upsert = this.db.prepare(`INSERT INTO ${table} (id, ordinal, payload) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET ordinal = excluded.ordinal, payload = excluded.payload`);
      const remove = this.db.prepare(`DELETE FROM ${table} WHERE id = ?`);
      values.forEach((value, ordinal) => {
        const payload = JSON.stringify(value);
        const old = current.get(value.id);
        if (!old || old.ordinal !== ordinal || old.payload !== payload) upsert.run(value.id, ordinal, payload);
        current.delete(value.id);
      });
      for (const id of current.keys()) remove.run(id);
    };
    syncList('sessions', state.sessions);
    syncList('generated_exercises', state.generatedExercises);
    syncList('reflections', state.reflections);
    syncList('daily_reviews', state.dailyReviews);
    syncList('exercise_pages', state.exercisePages);
    syncList('lesson_sessions', state.lessonSessions);
  }

  async read(): Promise<AppState> {
    return this.transaction(() => this.loadState(), true);
  }

  readModelSelection(): ModelSelection | undefined {
    const row = this.db.prepare('SELECT payload FROM model_settings WHERE id = 1').get() as { payload: string } | undefined;
    return row ? modelSelectionSchema.parse(JSON.parse(row.payload)) : undefined;
  }

  saveModelSelection(selection: ModelSelection): void {
    this.db.prepare('INSERT INTO model_settings (id, payload) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload')
      .run(JSON.stringify(modelSelectionSchema.parse(selection)));
  }

  async update<T>(mutate: (draft: AppState) => T): Promise<T> {
    if (this.inUpdate) throw new Error('Nested state updates are not supported.');
    return this.transaction(() => {
      this.inUpdate = true;
      try {
        const draft = this.loadState();
        const result = mutate(draft);
        if (result && typeof (result as { then?: unknown }).then === 'function') throw new Error('State mutation must be synchronous.');
        this.writeState(stateSchema.parse(draft) as AppState);
        return result;
      } finally {
        this.inUpdate = false;
      }
    });
  }

  saveSnapshot(dataUrl: string): string {
    if (!this.inUpdate) throw new Error('Snapshots must be saved inside a state update.');
    const validated = validateImage(dataUrl);
    const [, subtype, base64] = /^data:image\/(jpeg|png|webp);base64,(.*)$/.exec(validated)!;
    const data = Buffer.from(base64, 'base64');
    const hash = createHash('sha256').update(data).digest('hex');
    const existing = this.db.prepare('SELECT id FROM snapshots WHERE sha256 = ?').get(hash) as { id: string } | undefined;
    if (existing) return existing.id;
    const id = randomUUID();
    this.db.prepare('INSERT INTO snapshots (id, sha256, mime_type, data) VALUES (?, ?, ?, ?)').run(id, hash, `image/${subtype}`, data);
    return id;
  }

  getSnapshot(id: string): { data: Buffer; mimeType: string } | null {
    const row = this.db.prepare('SELECT mime_type, data FROM snapshots WHERE id = ?').get(id) as { mime_type: string; data: Uint8Array } | undefined;
    return row ? { data: Buffer.from(row.data), mimeType: row.mime_type } : null;
  }

  private initializeLibrary(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS library_courses (learner_id TEXT NOT NULL, id TEXT NOT NULL, ordinal INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE TABLE IF NOT EXISTS library_workspaces (learner_id TEXT NOT NULL, id TEXT NOT NULL, area_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS library_workspaces_area ON library_workspaces (learner_id, area_id);
      CREATE TABLE IF NOT EXISTS library_proposals (learner_id TEXT NOT NULL, id TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE TABLE IF NOT EXISTS library_documents (learner_id TEXT NOT NULL, id TEXT NOT NULL, course_id TEXT, workspace_id TEXT, file_sha256 TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE TABLE IF NOT EXISTS library_files (sha256 TEXT PRIMARY KEY, mime_type TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS library_pages (learner_id TEXT NOT NULL, document_id TEXT NOT NULL, page INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (learner_id, document_id, page));
      CREATE TABLE IF NOT EXISTS library_scans (learner_id TEXT NOT NULL, document_id TEXT NOT NULL, page INTEGER NOT NULL, lines TEXT NOT NULL, PRIMARY KEY (learner_id, document_id, page));
      CREATE TABLE IF NOT EXISTS library_marks (learner_id TEXT NOT NULL, id TEXT NOT NULL, document_id TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS library_marks_document ON library_marks (learner_id, document_id, created_at);
      CREATE TABLE IF NOT EXISTS library_revisions (learner_id TEXT NOT NULL, document_id TEXT NOT NULL, revision INTEGER NOT NULL, file_sha256 TEXT NOT NULL, size INTEGER NOT NULL, created_at TEXT NOT NULL, base_revision INTEGER, data BLOB NOT NULL, PRIMARY KEY (learner_id, document_id, revision));
      CREATE TABLE IF NOT EXISTS library_annotations (learner_id TEXT NOT NULL, document_id TEXT NOT NULL, id TEXT NOT NULL, page INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, document_id, id));
      CREATE TABLE IF NOT EXISTS library_learnings (learner_id TEXT NOT NULL, id TEXT NOT NULL, document_id TEXT NOT NULL, mark_id TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS library_learnings_document ON library_learnings (learner_id, document_id, created_at);
      CREATE TABLE IF NOT EXISTS library_learning_numbers (learner_id TEXT NOT NULL, scope TEXT NOT NULL, last INTEGER NOT NULL, PRIMARY KEY (learner_id, scope));
      CREATE TABLE IF NOT EXISTS practice_concepts (learner_id TEXT NOT NULL, id TEXT NOT NULL, course_id TEXT NOT NULL, due_day TEXT NOT NULL, status TEXT NOT NULL, mark_id TEXT, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS practice_concepts_due ON practice_concepts (learner_id, status, due_day);
      CREATE INDEX IF NOT EXISTS practice_concepts_course ON practice_concepts (learner_id, course_id);
      CREATE INDEX IF NOT EXISTS practice_concepts_mark ON practice_concepts (learner_id, mark_id);
      CREATE TABLE IF NOT EXISTS practice_items (learner_id TEXT NOT NULL, id TEXT NOT NULL, concept_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS practice_items_concept ON practice_items (learner_id, concept_id);
      CREATE TABLE IF NOT EXISTS practice_attempts (learner_id TEXT NOT NULL, id TEXT NOT NULL, item_id TEXT NOT NULL, concept_id TEXT NOT NULL, day TEXT NOT NULL, created_at TEXT NOT NULL, request_hash TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS practice_attempts_concept ON practice_attempts (learner_id, concept_id, day);
      CREATE INDEX IF NOT EXISTS practice_attempts_item ON practice_attempts (learner_id, item_id);
      CREATE TABLE IF NOT EXISTS practice_sessions (learner_id TEXT NOT NULL, id TEXT NOT NULL, day TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE TABLE IF NOT EXISTS practice_free_recall (learner_id TEXT NOT NULL, id TEXT NOT NULL, course_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE TABLE IF NOT EXISTS practice_weekly (learner_id TEXT NOT NULL, id TEXT NOT NULL, course_id TEXT NOT NULL, week_of TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id), UNIQUE (learner_id, course_id, week_of));
    `);
    const documentColumns = this.db.prepare('PRAGMA table_info(library_documents)').all() as { name: string }[];
    if (!documentColumns.some(column => column.name === 'workspace_id')) {
      this.db.exec(`
        ALTER TABLE library_documents RENAME TO library_documents_v5;
        CREATE TABLE library_documents (learner_id TEXT NOT NULL, id TEXT NOT NULL, course_id TEXT, workspace_id TEXT, file_sha256 TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
        INSERT INTO library_documents (learner_id, id, course_id, file_sha256, payload) SELECT learner_id, id, course_id, file_sha256, payload FROM library_documents_v5 ORDER BY rowid;
        DROP TABLE library_documents_v5;
      `);
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS library_documents_course ON library_documents (learner_id, course_id);
      CREATE INDEX IF NOT EXISTS library_documents_workspace ON library_documents (learner_id, workspace_id);
      CREATE INDEX IF NOT EXISTS library_documents_file ON library_documents (file_sha256);
    `);
    this.migrateCoursesToWorkspaces();
  }

  /** Runs once per learner: every course becomes an area holding one workspace of the same title, which takes its documents. */
  private migrateCoursesToWorkspaces(): void {
    const key = `library_workspaces:${this.learnerId}`;
    if (this.sql('SELECT 1 FROM metadata WHERE key = ?').get(key)) return;
    const courses = this.payloads<LibraryCourse>('SELECT payload FROM library_courses WHERE learner_id = ? ORDER BY ordinal');
    const createdAt = new Date().toISOString();
    for (const course of courses) {
      let workspace = this.payloads<LibraryWorkspace>(`SELECT payload FROM library_workspaces WHERE learner_id = ? AND area_id = ? ORDER BY json_extract(payload, '$.order'), rowid`, course.id)[0];
      if (!workspace) {
        workspace = { id: randomUUID(), areaId: course.id, title: course.title, ...(course.goal ? { goal: course.goal } : {}), order: 0, createdAt };
        this.libraryTx.putWorkspace(workspace);
      }
      for (const document of this.payloads<LibraryDocument>('SELECT payload FROM library_documents WHERE learner_id = ? AND course_id = ? AND workspace_id IS NULL ORDER BY rowid', course.id))
        this.libraryTx.putDocument({ ...document, workspaceId: workspace.id });
    }
    this.sql('INSERT INTO metadata (key, value) VALUES (?, ?)').run(key, createdAt);
  }

  private reading<T>(work: () => T): T {
    return this.inUpdate ? work() : this.transaction(work, true);
  }

  private payloads<T>(query: string, ...params: SQLInputValue[]): T[] {
    return json<T>(this.sql(query).all(this.learnerId, ...params));
  }

  private payload<T>(query: string, ...params: SQLInputValue[]): T | null {
    const row = this.sql(query).get(this.learnerId, ...params) as JsonRow | undefined;
    return row ? JSON.parse(row.payload) as T : null;
  }

  private requireRow(table: string, id: string, label: string): void {
    if (!this.sql(`SELECT 1 FROM ${table} WHERE learner_id = ? AND id = ?`).get(this.learnerId, id)) throw new Error(`${label} not found.`);
  }

  private requireSnapshots(ids: string[]): void {
    for (const id of ids) if (!this.sql('SELECT 1 FROM snapshots WHERE id = ?').get(id)) throw new Error('Snapshot not found.');
  }

  private revisionBytes(documentId: string, revision: number): Buffer | null {
    if (revision === 0) {
      const row = this.sql(`SELECT f.data FROM library_files f JOIN library_documents d ON d.file_sha256 = f.sha256 WHERE d.learner_id = ? AND d.id = ?`)
        .get(this.learnerId, documentId) as { data: Uint8Array } | undefined;
      return row ? Buffer.from(row.data) : null;
    }
    const row = this.sql('SELECT base_revision, data FROM library_revisions WHERE learner_id = ? AND document_id = ? AND revision = ?')
      .get(this.learnerId, documentId, revision) as { base_revision: number | null; data: Uint8Array } | undefined;
    if (!row) return null;
    if (row.base_revision === null) return Buffer.from(row.data);
    const base = this.revisionBytes(documentId, row.base_revision);
    return base && Buffer.concat([base, row.data]);
  }

  private collectFile(sha256: string): void {
    this.sql('DELETE FROM library_files WHERE sha256 = ? AND NOT EXISTS (SELECT 1 FROM library_documents WHERE file_sha256 = ?)').run(sha256, sha256);
  }

  readonly library: LibraryStore = {
    readLibrary: () => this.reading(() => ({
      courses: this.payloads<LibraryCourse>('SELECT payload FROM library_courses WHERE learner_id = ? ORDER BY ordinal'),
      documents: this.payloads<LibraryDocument>('SELECT payload FROM library_documents WHERE learner_id = ? ORDER BY rowid'),
    })),
    readWorkspaces: () => this.reading(() =>
      this.payloads<LibraryWorkspace>(`SELECT payload FROM library_workspaces WHERE learner_id = ? ORDER BY json_extract(payload, '$.order'), rowid`)),
    readProposals: () => this.reading(() =>
      this.payloads<OrganizeProposal>('SELECT payload FROM library_proposals WHERE learner_id = ? ORDER BY created_at, rowid')),
    readMarks: documentId => this.reading(() =>
      this.payloads<LibraryMark>('SELECT payload FROM library_marks WHERE learner_id = ? AND document_id = ? ORDER BY created_at, rowid', documentId)),
    readPages: (documentId, fromPage, toPage) => this.reading(() =>
      this.sql('SELECT page, text FROM library_pages WHERE learner_id = ? AND document_id = ? AND page BETWEEN ? AND ? ORDER BY page')
        .all(this.learnerId, documentId, fromPage, toPage).map(row => ({ page: row.page as number, text: row.text as string }))),
    readThinPages: (documentId, characters) => this.reading(() =>
      this.sql('SELECT page FROM library_pages WHERE learner_id = ? AND document_id = ? AND length(trim(text)) < ? ORDER BY page').all(this.learnerId, documentId, characters).map(row => row.page as number)),
    readScan: documentId => this.reading(() =>
      this.sql('SELECT page, lines FROM library_scans WHERE learner_id = ? AND document_id = ? ORDER BY rowid').all(this.learnerId, documentId).map(row => ({ page: row.page as number, lines: JSON.parse(row.lines as string) }))),
    readFile: sha256 => this.reading(() => {
      const row = this.sql(`SELECT mime_type, data FROM library_files WHERE sha256 = ?
        AND EXISTS (SELECT 1 FROM library_documents WHERE learner_id = ? AND file_sha256 = library_files.sha256)`)
        .get(sha256, this.learnerId) as { mime_type: string; data: Uint8Array } | undefined;
      return row ? { data: Buffer.from(row.data), mimeType: row.mime_type } : null;
    }),
    readRevisions: documentId => this.reading(() =>
      this.sql('SELECT revision, file_sha256, size, created_at FROM library_revisions WHERE learner_id = ? AND document_id = ? ORDER BY revision')
        .all(this.learnerId, documentId).map((row): DocumentRevision => ({ documentId, revision: row.revision as number, fileSha256: row.file_sha256 as string, createdAt: row.created_at as string, bytes: row.size as number }))),
    readRevisionFile: (documentId, revision) => this.reading(() => this.revisionBytes(documentId, revision)),
    readAnnotations: documentId => this.reading(() =>
      this.payloads<DocumentAnnotation>('SELECT payload FROM library_annotations WHERE learner_id = ? AND document_id = ? ORDER BY page, rowid', documentId)),
    readLearnings: (filter = {}) => this.reading(() => {
      const learnings = filter.documentId
        ? this.payloads<Learning>('SELECT payload FROM library_learnings WHERE learner_id = ? AND document_id = ? ORDER BY created_at, rowid', filter.documentId)
        : this.payloads<Learning>('SELECT payload FROM library_learnings WHERE learner_id = ? ORDER BY created_at, rowid');
      return learnings.filter(l => (!filter.id || l.id === filter.id) && (!filter.markId || l.markId === filter.markId)
        && (!filter.workspaceId || l.workspaceId === filter.workspaceId) && (!filter.courseId || l.courseId === filter.courseId));
    }),
    readConcepts: (filter = {}) => this.reading(() => {
      const where: string[] = [];
      const params: string[] = [];
      for (const [column, value, operator] of [['course_id', filter.courseId, '='], ['due_day', filter.dueOnOrBefore, '<='], ['status', filter.status, '='], ['mark_id', filter.markId, '='], [`json_extract(payload, '$.documentId')`, filter.documentId, '=']] as const) {
        if (value === undefined) continue;
        where.push(` AND ${column} ${operator} ?`);
        params.push(value);
      }
      if (filter.ids) { where.push(' AND id IN (SELECT value FROM json_each(?))'); params.push(JSON.stringify(filter.ids)); }
      return this.payloads<PracticeConcept>(`SELECT payload FROM practice_concepts WHERE learner_id = ?${where.join('')} ORDER BY rowid`, ...params);
    }),
    readItems: conceptIds => this.reading(() => conceptIds.length
      ? this.payloads<PracticeItem>('SELECT payload FROM practice_items WHERE learner_id = ? AND concept_id IN (SELECT value FROM json_each(?)) ORDER BY rowid', JSON.stringify(conceptIds))
      : []),
    readItemsById: ids => this.reading(() => ids.length
      ? this.payloads<PracticeItem>('SELECT payload FROM practice_items WHERE learner_id = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid', JSON.stringify(ids))
      : []),
    readAttempts: filter => this.reading(() => {
      const where: string[] = [];
      const params: string[] = [];
      if (filter.ids) { where.push(' AND id IN (SELECT value FROM json_each(?))'); params.push(JSON.stringify(filter.ids)); }
      if (filter.conceptId !== undefined) { where.push(' AND concept_id = ?'); params.push(filter.conceptId); }
      if (filter.itemId !== undefined) { where.push(' AND item_id = ?'); params.push(filter.itemId); }
      if (filter.sinceDay !== undefined) { where.push(' AND day >= ?'); params.push(filter.sinceDay); }
      return this.payloads<PracticeAttempt>(`SELECT payload FROM practice_attempts WHERE learner_id = ?${where.join('')} ORDER BY created_at, rowid`, ...params);
    }),
    readSession: id => this.reading(() => this.payload<SessionPlan>('SELECT payload FROM practice_sessions WHERE learner_id = ? AND id = ?', id)),
    readFreeRecall: id => this.reading(() => this.payload<FreeRecall>('SELECT payload FROM practice_free_recall WHERE learner_id = ? AND id = ?', id)),
    readFreeRecalls: filter => this.reading(() => this.payloads<FreeRecall>(
      `SELECT payload FROM practice_free_recall WHERE learner_id = ?${filter.courseId === undefined ? '' : ' AND course_id = ?'} ORDER BY rowid`,
      ...(filter.courseId === undefined ? [] : [filter.courseId])).filter(recall => !filter.status || recall.status === filter.status)),
    readSnapshot: id => this.getSnapshot(id),
    readWeekly: (courseId, weekOf) => this.reading(() =>
      this.payload<WeeklyEntry>('SELECT payload FROM practice_weekly WHERE learner_id = ? AND course_id = ? AND week_of = ?', courseId, weekOf)),
    update: <T>(work: (tx: LibraryTx) => T): T => {
      if (this.inUpdate) throw new Error('Nested state updates are not supported.');
      return this.transaction(() => {
        this.inUpdate = true;
        try {
          const result = work(this.libraryTx);
          if (result && typeof (result as { then?: unknown }).then === 'function') throw new Error('Library updates must be synchronous.');
          return result;
        } finally {
          this.inUpdate = false;
        }
      });
    },
  };

  private readonly libraryTx: LibraryTx = {
    putCourse: input => {
      const course = libraryCourseSchema.parse(input);
      this.sql(`INSERT INTO library_courses (learner_id, id, ordinal, payload)
        VALUES (?, ?, (SELECT COALESCE(MAX(ordinal) + 1, 0) FROM library_courses WHERE learner_id = ?), ?)
        ON CONFLICT(learner_id, id) DO UPDATE SET payload = excluded.payload`).run(this.learnerId, course.id, this.learnerId, JSON.stringify(course));
    },
    deleteCourse: id => {
      for (const row of this.sql('SELECT id FROM library_documents WHERE learner_id = ? AND course_id = ?').all(this.learnerId, id)) this.libraryTx.deleteDocument(row.id as string);
      this.sql('DELETE FROM library_workspaces WHERE learner_id = ? AND area_id = ?').run(this.learnerId, id);
      this.sql('DELETE FROM library_courses WHERE learner_id = ? AND id = ?').run(this.learnerId, id);
    },
    putWorkspace: input => {
      const workspace = libraryWorkspaceSchema.parse(input);
      this.requireRow('library_courses', workspace.areaId, 'Area');
      const previous = this.sql('SELECT area_id FROM library_workspaces WHERE learner_id = ? AND id = ?').get(this.learnerId, workspace.id) as { area_id: string } | undefined;
      if (previous && previous.area_id !== workspace.areaId) throw new Error('A workspace cannot change area.');
      this.sql(`INSERT INTO library_workspaces (learner_id, id, area_id, payload) VALUES (?, ?, ?, ?)
        ON CONFLICT(learner_id, id) DO UPDATE SET payload = excluded.payload`).run(this.learnerId, workspace.id, workspace.areaId, JSON.stringify(workspace));
    },
    deleteWorkspace: id => {
      if (this.sql('SELECT 1 FROM library_documents WHERE learner_id = ? AND workspace_id = ?').get(this.learnerId, id)) throw new Error('Workspace still holds documents.');
      this.sql('DELETE FROM library_workspaces WHERE learner_id = ? AND id = ?').run(this.learnerId, id);
    },
    putProposal: input => {
      const proposal = organizeProposalSchema.parse(input);
      this.sql(`INSERT INTO library_proposals (learner_id, id, created_at, status, payload) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(learner_id, id) DO UPDATE SET status = excluded.status, payload = excluded.payload`).run(this.learnerId, proposal.id, proposal.createdAt, proposal.status, JSON.stringify(proposal));
    },
    putDocument: input => {
      const document = libraryDocumentSchema.parse(input);
      if (document.workspaceId) {
        const workspace = this.sql('SELECT area_id FROM library_workspaces WHERE learner_id = ? AND id = ?').get(this.learnerId, document.workspaceId) as { area_id: string } | undefined;
        if (!workspace) throw new Error('Workspace not found.');
        if (workspace.area_id !== document.courseId) throw new Error('Workspace belongs to a different area.');
      }
      if (!this.sql('SELECT 1 FROM library_files WHERE sha256 = ?').get(document.fileSha256)) throw new Error('Document file not found.');
      const previous = this.sql('SELECT file_sha256 FROM library_documents WHERE learner_id = ? AND id = ?').get(this.learnerId, document.id) as { file_sha256: string } | undefined;
      this.sql(`INSERT INTO library_documents (learner_id, id, course_id, workspace_id, file_sha256, payload) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(learner_id, id) DO UPDATE SET course_id = excluded.course_id, workspace_id = excluded.workspace_id, file_sha256 = excluded.file_sha256, payload = excluded.payload`)
        .run(this.learnerId, document.id, document.courseId ?? null, document.workspaceId ?? null, document.fileSha256, JSON.stringify(document));
      if (previous && previous.file_sha256 !== document.fileSha256) this.collectFile(previous.file_sha256);
    },
    deleteDocument: id => {
      const row = this.sql('SELECT file_sha256 FROM library_documents WHERE learner_id = ? AND id = ?').get(this.learnerId, id) as { file_sha256: string } | undefined;
      if (!row) return;
      for (const table of ['library_pages', 'library_scans', 'library_marks', 'library_revisions', 'library_annotations', 'library_learnings']) this.sql(`DELETE FROM ${table} WHERE learner_id = ? AND document_id = ?`).run(this.learnerId, id);
      this.sql('DELETE FROM library_documents WHERE learner_id = ? AND id = ?').run(this.learnerId, id);
      this.collectFile(row.file_sha256);
    },
    putFile: (data, mimeType) => {
      if (!(LIBRARY_MIME_TYPES as readonly string[]).includes(mimeType)) throw new Error('Unsupported document type.');
      if (!data.length || data.length > MAX_LIBRARY_FILE_BYTES) throw new Error('Document file must be between 1 byte and 150 MB.');
      const sha256 = createHash('sha256').update(data).digest('hex');
      this.sql('INSERT OR IGNORE INTO library_files (sha256, mime_type, size, data) VALUES (?, ?, ?, ?)').run(sha256, mimeType, data.length, data);
      return sha256;
    },
    putPages: (documentId, input) => {
      this.requireRow('library_documents', documentId, 'Document');
      const upsert = this.sql(`INSERT INTO library_pages (learner_id, document_id, page, text) VALUES (?, ?, ?, ?)
        ON CONFLICT(learner_id, document_id, page) DO UPDATE SET text = excluded.text`);
      for (const page of libraryPagesSchema.parse(input)) upsert.run(this.learnerId, documentId, page.page, page.text);
    },
    putScan: (documentId, { page, lines }) => {
      this.requireRow('library_documents', documentId, 'Document');
      this.sql('INSERT INTO library_scans (learner_id, document_id, page, lines) VALUES (?, ?, ?, ?) ON CONFLICT(learner_id, document_id, page) DO UPDATE SET lines = excluded.lines')
        .run(this.learnerId, documentId, page, JSON.stringify(lines));
    },
    putRevision: (documentId, data, createdAt) => {
      if (!data.length || data.length > MAX_LIBRARY_FILE_BYTES) throw new Error('Document file must be between 1 byte and 150 MB.');
      const document = this.sql(`SELECT f.sha256, f.size FROM library_documents d JOIN library_files f ON f.sha256 = d.file_sha256 WHERE d.learner_id = ? AND d.id = ?`)
        .get(this.learnerId, documentId) as { sha256: string; size: number } | undefined;
      if (!document) throw new Error('Document not found.');
      const saved = this.sql('SELECT revision, file_sha256, size FROM library_revisions WHERE learner_id = ? AND document_id = ? ORDER BY revision DESC')
        .all(this.learnerId, documentId) as { revision: number; file_sha256: string; size: number }[];
      const revision = (saved[0]?.revision ?? 0) + 1;
      const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
      const base = [...saved, { revision: 0, file_sha256: document.sha256, size: document.size }]
        .find(candidate => candidate.size < data.length && digest(data.subarray(0, candidate.size)) === candidate.file_sha256);
      const fileSha256 = digest(data);
      this.sql('INSERT INTO library_revisions (learner_id, document_id, revision, file_sha256, size, created_at, base_revision, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(this.learnerId, documentId, revision, fileSha256, data.length, createdAt, base?.revision ?? null, base ? data.subarray(base.size) : data);
      return { documentId, revision, fileSha256, createdAt, bytes: data.length };
    },
    putAnnotations: (documentId, input) => {
      this.requireRow('library_documents', documentId, 'Document');
      const annotations = input.map(annotation => documentAnnotationSchema.parse(annotation));
      if (annotations.some(annotation => annotation.documentId !== documentId)) throw new Error('Annotation belongs to a different document.');
      this.sql('DELETE FROM library_annotations WHERE learner_id = ? AND document_id = ?').run(this.learnerId, documentId);
      const insert = this.sql('INSERT INTO library_annotations (learner_id, document_id, id, page, payload) VALUES (?, ?, ?, ?, ?)');
      for (const annotation of annotations) insert.run(this.learnerId, documentId, annotation.id, annotation.page, JSON.stringify(annotation));
    },
    putMark: input => {
      const mark = libraryMarkSchema.parse(input);
      this.requireRow('library_documents', mark.documentId, 'Document');
      this.sql(`INSERT INTO library_marks (learner_id, id, document_id, created_at, payload) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(learner_id, id) DO UPDATE SET document_id = excluded.document_id, created_at = excluded.created_at, payload = excluded.payload`)
        .run(this.learnerId, mark.id, mark.documentId, mark.createdAt, JSON.stringify(mark));
    },
    deleteMark: id => { this.sql('DELETE FROM library_marks WHERE learner_id = ? AND id = ?').run(this.learnerId, id); },
    putLearning: input => {
      const learning = learningSchema.parse(input);
      this.requireRow('library_documents', learning.documentId, 'Document');
      this.sql(`INSERT INTO library_learnings (learner_id, id, document_id, mark_id, created_at, payload) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(learner_id, id) DO UPDATE SET document_id = excluded.document_id, mark_id = excluded.mark_id, payload = excluded.payload`)
        .run(this.learnerId, learning.id, learning.documentId, learning.markId, learning.createdAt, JSON.stringify(learning));
    },
    deleteLearning: id => { this.sql('DELETE FROM library_learnings WHERE learner_id = ? AND id = ?').run(this.learnerId, id); },
    nextLearningNumber: scope => (this.sql(`INSERT INTO library_learning_numbers (learner_id, scope, last) VALUES (?, ?, 1)
      ON CONFLICT(learner_id, scope) DO UPDATE SET last = last + 1 RETURNING last`).get(this.learnerId, scope) as { last: number }).last,
    putConcept: input => {
      const concept = practiceConceptSchema.parse(input);
      this.sql(`INSERT INTO practice_concepts (learner_id, id, course_id, due_day, status, mark_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(learner_id, id) DO UPDATE SET course_id = excluded.course_id, due_day = excluded.due_day, status = excluded.status, mark_id = excluded.mark_id, payload = excluded.payload`)
        .run(this.learnerId, concept.id, concept.courseId, concept.schedule.dueDay, concept.status, concept.markId ?? null, JSON.stringify(concept));
    },
    putItem: input => {
      const item = practiceItemSchema.parse(input);
      this.requireRow('practice_concepts', item.conceptId, 'Concept');
      this.sql(`INSERT INTO practice_items (learner_id, id, concept_id, payload) VALUES (?, ?, ?, ?)
        ON CONFLICT(learner_id, id) DO UPDATE SET concept_id = excluded.concept_id, payload = excluded.payload`)
        .run(this.learnerId, item.id, item.conceptId, JSON.stringify(item));
    },
    putAttempt: input => {
      const attempt = practiceAttemptSchema.parse(input);
      const item = this.sql('SELECT concept_id FROM practice_items WHERE learner_id = ? AND id = ?').get(this.learnerId, attempt.itemId) as { concept_id: string } | undefined;
      if (item?.concept_id !== attempt.conceptId) throw new Error('Attempt item not found.');
      this.requireSnapshots([...attempt.snapshotIds, ...(attempt.earlierPageIds ?? []), ...(attempt.sayBack?.snapshotIds ?? []), ...(attempt.dispute?.turns.flatMap(turn => turn.snapshotIds ?? []) ?? [])]);
      const existing = this.sql('SELECT request_hash, payload FROM practice_attempts WHERE learner_id = ? AND id = ?').get(this.learnerId, attempt.id) as { request_hash: string; payload: string } | undefined;
      if (existing && existing.request_hash !== attempt.requestHash) throw new Error('Attempt ID was already used for a different request.');
      if (existing && !isDeepStrictEqual(gradingFree(JSON.parse(existing.payload)), gradingFree(attempt))) throw new Error('Only attempt status and grading can change.');
      this.sql(`INSERT INTO practice_attempts (learner_id, id, item_id, concept_id, day, created_at, request_hash, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(learner_id, id) DO UPDATE SET payload = excluded.payload`)
        .run(this.learnerId, attempt.id, attempt.itemId, attempt.conceptId, attempt.day, attempt.createdAt, attempt.requestHash, JSON.stringify(attempt));
    },
    putSession: input => {
      const session = sessionPlanSchema.parse(input);
      this.sql('INSERT INTO practice_sessions (learner_id, id, day, payload) VALUES (?, ?, ?, ?) ON CONFLICT(learner_id, id) DO UPDATE SET day = excluded.day, payload = excluded.payload')
        .run(this.learnerId, session.id, session.day, JSON.stringify(session));
    },
    putFreeRecall: input => {
      const recall = freeRecallSchema.parse(input);
      this.requireSnapshots(recall.snapshotIds);
      this.sql('INSERT INTO practice_free_recall (learner_id, id, course_id, payload) VALUES (?, ?, ?, ?) ON CONFLICT(learner_id, id) DO UPDATE SET course_id = excluded.course_id, payload = excluded.payload')
        .run(this.learnerId, recall.id, recall.courseId, JSON.stringify(recall));
    },
    putWeekly: input => {
      const entry = weeklyEntrySchema.parse(input);
      this.requireSnapshots(entry.summarySheet?.snapshotIds ?? []);
      this.sql(`INSERT INTO practice_weekly (learner_id, id, course_id, week_of, payload) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(learner_id, id) DO UPDATE SET course_id = excluded.course_id, week_of = excluded.week_of, payload = excluded.payload`)
        .run(this.learnerId, entry.id, entry.courseId, entry.weekOf, JSON.stringify(entry));
    },
    saveSnapshot: dataUrl => this.saveSnapshot(dataUrl),
  };

  close(): void {
    this.db.close();
  }
}
