import { DocumentCovers } from './document-covers.js';
import express, { type Request, type Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ZodError, z } from 'zod';
import { modules, exercises } from '../shared/curriculum.js';
import { MAX_EXERCISE_PAGES, type AppState, type DailyReview, type Exercise, type LessonSession, type Module, type Progress, type Session, type TutorRequest, type TutorResponse } from '../shared/types.js';
import { generateInstructions, lessonInstructions, normalizeGeneratedMath, reviewInstructions, tutorInstructions, verifyInstructions, type AIAsk } from './ai.js';
import { dailyReviewRequestSchema, exerciseSchema, generateRequestSchema, lessonChatRequestSchema, pageRequestSchema, profilePatchSchema, progressPatchSchema, reflectionRequestSchema, reviewOutputSchema, tutorRequestSchema, tutorResponseSchema, validateImage } from './schema.js';
import { StateStore } from './state.js';
import { recentPhotos } from './chat-photos.js';
import { cameraBridge } from './camera.js';
import { LearningService } from './learning-service.js';
import { learningRoutes } from './learning-routes.js';
import { AssessmentService } from './assessment-service.js';
import { assessmentRoutes } from './assessment-routes.js';
import { LearningProviderError, type LearningAgentProvider } from './learning-provider.js';
import { PersonalizationError, PersonalizationWorkspace } from './personalization.js';
import { createPersonalizedAsk } from './personalization-ai.js';
import type { ModelRuntime } from './model-runtime.js';
import { AiPauseService, isPausedFailure } from './ai-pause.js';
import { describeProblem, ProblemLog, routeShape, type ProblemsView } from '../shared/problems.js';
import { profileDefaults } from './personalization-tools.js';
import type { LibraryStore } from './library-contracts.js';
import type { PracticeAttempt, PracticeMap } from '../shared/practice.js';
import { LibraryService } from './library-service.js';
import { PracticeService } from './practice-service.js';
import { createLibraryAI } from './library-ai.js';
import { pdfExtractor } from './pdf-pages.js';
import type { ScanReader } from './ocr-reader.js';
import { ScanService } from './scan-service.js';
import { libraryRoutes, type LibraryApi } from './library-routes.js';
import { learningsRoutes, type LearningsApi } from './learnings-routes.js';
import { buildOutline } from './learnings-outline.js';
import { practiceRoutes, type PracticeApi } from './practice-routes.js';
import type { Embedder } from './search-embedder.js';
import { AskService } from './search-ask.js';
import { searchRoutes } from './search-routes.js';
import { SearchService } from './search-service.js';
import type { Retrieval } from './retrieval-service.js';
import { SearchStore } from './search-store.js';
import { ConnectionsStore } from './connections-store.js';
import { ThreadsStore } from './threads-store.js';
import { ThreadsService } from './threads-service.js';
import { EpubService, sectionStarts } from './epub-service.js';
import { EpubStore } from './epub-store.js';
import { epubRoutes } from './epub-routes.js';
import { pastWorkRoutes } from './past-work.js';
import { threadsRoutes } from './threads-routes.js';
import { learningReveal } from './learnings-outline.js';
import { localDay } from '../shared/spacing.js';
import { ConnectionsService, type LearningsReader } from './connections-service.js';
import { connectionsRoutes } from './connections-routes.js';
import { canvasRoutes } from './canvas-routes.js';
import { CanvasService } from './canvas-service.js';
import { CanvasStore } from './canvas-store.js';
import { AgentService, type AgentOptions } from './agent-service.js';
import { cronTimes, DEFAULT_CHECKIN_CRON } from './agent-planner.js';
import { AgentStore } from './agent-store.js';
import { agentRoutes } from './agent-routes.js';
import { gradingSources } from './agent-grounding.js';
import { defaultPreferences, learningModeFor, type Preferences } from '../shared/preferences.js';
import { ConnectionsAIService, type ConnectionsAI } from './connections-ai.js';
import { CluesAIService } from './clues-ai.js';
import { SayBackAIService } from './say-back-ai.js';
import { VerifyAIService } from './verify-ai.js';
import type { Chapter } from '../shared/mindmaps.js';
import { AnswersAIService, type AnswersAI } from './answers-ai.js';
import { answersRoutes } from './answers-watch.js';
import { pdfChapters } from './mindmap-chapters.js';
import { mindMapRoutes } from './mindmap-routes.js';
import { MindMapService, MindMapStore } from './mindmap-service.js';
import { VoiceStore } from './voice-store.js';
import type { Transcriber } from './voice-transcriber.js';
import { createVoiceService, voiceRoutes } from './voice-routes.js';
import { PreferencesStore } from './preferences-store.js';
import { preferencesRoutes } from './preferences-routes.js';
import { DataService } from './data-service.js';
import { dataRoutes } from './data-routes.js';
import { AwayStore } from './away-store.js';
import { awayRoutes } from './away-routes.js';
import { DevicesStore } from './devices-store.js';
import { DevicesService } from './devices-service.js';
import { devicesRoutes } from './devices-routes.js';
import { LanPhoneListener, phoneApp } from './devices-lan.js';
import type { Transcribe } from './devices-video.js';
import { pageReader } from './notes-folder-ai.js';
import { PluginsStore } from './plugins-store.js';
import { PluginsService } from './plugins-service.js';
import { pluginsRoutes } from './plugins-routes.js';
import { blocksRoutes } from './blocks-routes.js';
import { createPluginAsk } from './plugins-ask.js';
import packageJson from '../package.json' with { type: 'json' };
import { AwayBatchStore } from './away-batches.js';
import { AwayService } from './away-service.js';
import { dueItemsBatch, type NextBatch } from './away-plan.js';
import { practiceGrader, type AwayGrader } from './away-grader.js';
import { createAnswerSplitter, type AnswerSplitter } from './away-ai.js';
import type { Transcribe as AwayTranscribe } from './away-answers.js';
import type { AwayDriver } from './away-channel.js';
import { MailChannel } from './mail-channel.js';
import type { InboxOptions } from './mail-inbox.js';
import { WhatsAppChannel, type WhatsAppOptions } from './whatsapp-channel.js';

const curatedExercises = exercises as Exercise[];
const curriculumModules = modules as Module[];
const moduleMap = new Map(curriculumModules.map(module => [module.id, module]));
const curatedMap = new Map(curatedExercises.map(exercise => [exercise.id, exercise]));

type AppOptions = { pluginsPath?: string; agent?: AgentOptions; runtimeFactory?: (store: StateStore) => ModelRuntime; learningProvider?: LearningAgentProvider; personalizationProvider?: LearningAgentProvider; learningConfigured?: boolean; dbPath?: string; legacyStatePath?: string; libraryStore?: LibraryStore; embedder?: Embedder; retrieval?: Retrieval; libraryServices?: { library: LibraryApi & LearningsApi & Lifecycle; practice: PracticeApi & Lifecycle }; learnings?: LearningsReader; connectionsAI?: ConnectionsAI; answersAI?: AnswersAI; transcriber?: Transcriber; scanReader?: ScanReader; chapters?: (documentId: string) => Promise<Chapter[]>; ai?: AIAsk; aiConfigured?: boolean; model?: string; distPath?: string; workspacePath?: string;
  /** Phone pairing: the home-network port and address (tests replace them), and local speech-to-text for phone videos. */
  phone?: { port?: number; address?: () => string | null }; transcribe?: Transcribe;
  away?: { channels?: { email?: InboxOptions; whatsapp?: WhatsAppOptions }; nextBatch?: NextBatch; grader?: AwayGrader; splitter?: AnswerSplitter; transcribe?: AwayTranscribe; clock?: () => Date; timeZone?: string } };
type Lifecycle = { recover(): unknown; stop(): void };
export const contentSecurityPolicy = "script-src 'self' 'unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
/** The PDF viewer (public/pdfjs) runs in a same-origin frame inside the reader. */
export const pdfViewerSecurityPolicy = contentSecurityPolicy.replace("frame-ancestors 'none'", "frame-ancestors 'self'");
class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
const body = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HttpError(400, 'Invalid request: ' + parsed.error.issues.map(issue => issue.path.join('.') || 'body').join(', '));
  return parsed.data;
};
const findExercise = (state: AppState, id: string) => curatedMap.get(id) ?? state.generatedExercises.find(exercise => exercise.id === id);
const defaultProgress = (exerciseId: string): Progress => ({ exerciseId, status: 'started', confidence: 0,
  updatedAt: new Date().toISOString(), hintCount: 0, lastScore: null, nextReviewAt: null });
const failAI = (error: unknown): never => {
  if (error instanceof LearningProviderError) {
    if (error.code === 'CODEX_INPUT_TOO_LARGE') throw new HttpError(400, error.message);
    // The pause message says the work is saved and will continue on its own.
    if (error.code === 'CODEX_LIMIT' || error.code === 'AI_PAUSED') throw new HttpError(503, error.message);
    if (error.code === 'CODEX_RATE_LIMIT' || error.code === 'API_RATE_LIMIT' || error.code === 'CODEX_BUSY') throw new HttpError(429, 'The tutor is temporarily rate limited or busy. Try again shortly.');
    if (error.code === 'CODEX_TIMEOUT' || error.code === 'API_TIMEOUT') throw new HttpError(504, 'The tutor timed out. Try again.');
    if (error.code === 'CODEX_AUTH' || error.code === 'CODEX_UNAVAILABLE') throw new HttpError(503, 'Codex tutoring is unavailable. Check Codex sign-in and local installation.');
    if (error.code === 'CODEX_MODEL') throw new HttpError(503, 'The selected Codex model is unavailable. Choose an available model in Settings or check your account access.');
    if (error.code === 'CODEX_UPGRADE') throw new HttpError(503, 'This model needs a newer Codex CLI. Update the local adapter configured by CODEX_BIN.');
    if (error.code === 'API_AUTH') throw new HttpError(503, 'The AI service is not authorized. Check server credentials.');
    if (error.code === 'API_CREDITS') throw new HttpError(503, isPausedFailure(error.message) ? error.message : 'OpenAI credits are exhausted. Add credits or configure another tutor provider.');
    if (error.code.startsWith('CLAUDE_')) {
      const status = { CLAUDE_INPUT_TOO_LARGE: 400, CLAUDE_INPUT: 400, CLAUDE_RATE_LIMIT: 429, CLAUDE_TIMEOUT: 504 }[error.code] ?? (['CLAUDE_AUTH', 'CLAUDE_UNAVAILABLE', 'CLAUDE_LIMIT', 'CLAUDE_BILLING', 'CLAUDE_MODEL'].includes(error.code) ? 503 : 502);
      throw new HttpError(status, error.message);
    }
  }
  if (error instanceof Error && error.message === 'AI_BUSY') throw new HttpError(429, 'The tutor is busy. Try again shortly.');
  if (error instanceof Error) {
    if (error.message === 'AI_CODEX_LIMIT') throw new HttpError(503, 'Codex usage limit reached. Try again when it resets or configure OpenAI API credits.');
    if (error.message === 'AI_CODEX_UPGRADE') throw new HttpError(503, 'This model needs a newer Codex CLI. Update the local adapter configured by CODEX_BIN.');
    if (error.message === 'AI_CODEX_MODEL') throw new HttpError(503, 'The configured Codex model is unavailable. Check CODEX_TUTOR_MODEL and CODEX_MODEL.');
    if (error.message === 'AI_CODEX_AUTH' || error.message === 'AI_CODEX_UNAVAILABLE') throw new HttpError(503, 'Codex tutoring is unavailable. Check Codex sign-in and local installation.');
    if (error.message === 'AI_TIMEOUT') throw new HttpError(504, 'The tutor timed out. Try again.');
  }
  const e = error as { status?: number; code?: string; error?: { code?: string } };
  if (e?.code === 'credit_balance_exhausted' || e?.code === 'insufficient_quota' || e?.error?.code === 'insufficient_quota' || e?.error?.code === 'credit_balance_exhausted')
    throw new HttpError(503, 'OpenAI credits are exhausted. Add credits or configure another tutor provider.');
  if (e?.status === 429) throw new HttpError(429, 'The AI service is rate limited. Try again shortly.');
  if (e?.status === 401 || e?.status === 403) throw new HttpError(503, 'The AI service is not authorized. Check server credentials.');
  throw new HttpError(502, 'The AI service could not complete this request. Try again.');
};
const safeAI = async (ai: AIAsk, ...args: Parameters<AIAsk>) => { try { return await ai(...args); } catch (error) { return failAI(error); } };

function normalizeTutor(value: unknown, mode: TutorRequest['mode'], exercise: Exercise, hasWork: boolean, language: 'en' | 'fr'): TutorResponse {
  const rawSchema = tutorResponseSchema.extend({ workRelevant: z.boolean(), workLegible: z.boolean(), assessmentRequested: z.boolean().optional() });
  const parsed = rawSchema.safeParse(value);
  if (!parsed.success) throw new HttpError(502, 'The tutor returned an invalid response. Try again.');
  const { workRelevant, workLegible, assessmentRequested: _assessment, ...response } = parsed.data;
  if (mode === 'hint') return { ...response, kind: 'hint', score: null, criteria: [] };
  if (mode === 'explain' || mode === 'question') return { ...response, kind: 'explanation', score: null, criteria: [] };
  // Only the explicit Grade my work action may produce a score, regardless of model intent.
  if (mode !== 'check')
    return { ...response, kind: response.kind === 'feedback' ? 'explanation' : response.kind, score: null, criteria: [] };
  const rubric = exercise.rubric;
  const matched = response.criteria.length === rubric.length && rubric.every(r => {
    const item = response.criteria.find(c => c.criterion === r.criterion);
    return item && item.max === r.points && item.awarded >= 0 && item.awarded <= r.points;
  });
  if (!hasWork || !response.readable || !workRelevant || !workLegible || !response.observation.trim() || !matched) {
    const french = language === 'fr';
    return { ...response, kind: 'clarify', readable: false, score: null, criteria: [], confidence: 'low',
      feedback: french ? 'Je ne peux pas évaluer ce travail de façon fiable pour le moment.' : 'I cannot grade this work reliably yet.',
      nextStep: french ? 'Montrez une étape lisible de votre travail ou saisissez-la.' : 'Show one readable step of your work or type it out.',
      question: french ? 'Pouvez-vous partager une vue plus nette de votre démarche ?' : 'Could you share a clearer view of your working?' };
  }
  const total = rubric.reduce((sum, r) => sum + r.points, 0);
  const awarded = response.criteria.reduce((sum, c) => sum + c.awarded, 0);
  return { ...response, kind: 'feedback', score: Math.round(100 * awarded / total), criteria: response.criteria };
}

function normalizeLesson(value: unknown): TutorResponse {
  const parsed = tutorResponseSchema.extend({ workRelevant: z.boolean(), workLegible: z.boolean(), assessmentRequested: z.boolean().optional() }).safeParse(value);
  if (!parsed.success || !parsed.data.feedback.trim()) throw new HttpError(502, 'The tutor returned an invalid response. Try again.');
  const { workRelevant: _relevant, workLegible: _legible, assessmentRequested: _assessment, ...response } = parsed.data;
  return { ...response, kind: response.kind === 'feedback' ? 'explanation' : response.kind,
    observation: '', score: null, criteria: [], readable: false };
}

function lessonHistory(state: AppState, moduleId: string) {
  return state.lessonSessions.filter(session => session.moduleId === moduleId).slice(-8).flatMap(session => [
    { role: 'user' as const, content: session.requestText, snapshotIds: session.snapshotIds ?? [] },
    { role: 'assistant' as const, content: [session.response.feedback, session.response.nextStep, session.response.question].filter(Boolean).join('\n').slice(0, 2000) },
  ]);
}

function storedHistory(state: AppState, exerciseId: string) {
  return state.sessions.filter(session => session.exerciseId === exerciseId).slice(-8).flatMap(session => [
    { role: 'user' as const, content: [session.requestText,
      (session.snapshotIds?.length ?? (session.snapshotId ? 1 : 0)) > 0
        ? `[Submitted ${session.snapshotIds?.length ?? 1} photo(s) of work]` : '',
    ].filter(Boolean).join('\n') || `[Asked for ${session.mode}]` },
    { role: 'assistant' as const, content: [
      session.response.observation && `Observation: ${session.response.observation}`,
      session.response.feedback,
      session.response.score !== null && `Score: ${session.response.score}%`,
      ...session.response.criteria.map(item => `${item.criterion}: ${item.awarded}/${item.max}. ${item.comment}`),
      session.response.nextStep && `Next step: ${session.response.nextStep}`,
      session.response.question,
    ].filter(Boolean).join('\n').slice(0, 2000) },
  ]);
}

function submittedImages(store: StateStore, state: AppState, exerciseId: string, pageIds: string[] | undefined, currentImage: string | undefined, attachments: string[] = []) {
  const ids = pageIds ?? [];
  if (new Set(ids).size !== ids.length) throw new HttpError(400, 'Each saved page may be selected only once.');
  if (ids.length > MAX_EXERCISE_PAGES) throw new HttpError(400, `Select at most ${MAX_EXERCISE_PAGES} saved pages.`);
  const pages = ids.map(id => {
    const page = state.exercisePages.find(item => item.id === id && item.exerciseId === exerciseId);
    if (!page) throw new HttpError(400, 'A selected page is missing or belongs to another exercise.');
    return page;
  });
  const images: string[] = [];
  const snapshotIds: string[] = [];
  const imageOrder: { position: number; source: 'saved page' | 'current photo' | 'attached photo'; description: string; pageId?: string }[] = [];
  let totalBytes = 0;
  for (const page of pages) {
    const snapshot = store.getSnapshot(page.snapshotId);
    if (!snapshot) throw new HttpError(409, 'A saved page photo is unavailable.');
    totalBytes += snapshot.data.length;
    images.push(`data:${snapshot.mimeType};base64,${snapshot.data.toString('base64')}`);
    snapshotIds.push(page.snapshotId);
    imageOrder.push({ position: images.length, source: 'saved page', description: `Saved page ${images.length} for this exercise.`, pageId: page.id });
  }
  if (currentImage !== undefined) {
    try { validateImage(currentImage); } catch (error) { throw new HttpError(400, (error as Error).message); }
    totalBytes += Buffer.from(currentImage.split(',')[1], 'base64').length;
    images.push(currentImage);
    imageOrder.push({ position: images.length, source: 'current photo',
      description: 'Fresh current photo. It may overlap a saved page; count visible work only once.' });
  }
  for (const image of attachments) {
    images.push(image); totalBytes += Buffer.from(image.split(',')[1], 'base64').length;
    imageOrder.push({ position: images.length, source: 'attached photo', description: 'Photo attached to this message.' });
  }
  if (images.length > 21) throw new HttpError(400, 'Select at most 21 photos including saved pages and the current view.');
  if (totalBytes > 25_000_000) throw new HttpError(400, 'Selected photos exceed 25 MB combined. Remove some pages.');
  return { images, snapshotIds, imageOrder };
}

function onLocalDate(timestamp: string, date: string, timeZone: string): boolean {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(timestamp)) === date;
}

const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const practiceAttemptsOn = (store: LibraryStore, date: string, timeZone: string) => store.readAttempts({ sinceDay: dayBefore(date) })
  .filter(attempt => attempt.status === 'complete' && onLocalDate(attempt.createdAt, date, timeZone))
  .map(({ id, createdAt, itemId, conceptId, kind, confidence, hintUsed, grade, override, missing }: PracticeAttempt) =>
    ({ id, createdAt, itemId, conceptId, kind, confidence, hintUsed, grade: override?.grade ?? grade, missing }));

function reviewEvidence(state: AppState, date: string, timeZone: string, practiceAttempts: ReturnType<typeof practiceAttemptsOn>) {
  const sessions = state.sessions.filter(item => onLocalDate(item.createdAt, date, timeZone));
  const reflections = state.reflections.filter(item => onLocalDate(item.createdAt, date, timeZone));
  const lessonSessions = state.lessonSessions.filter(item => onLocalDate(item.createdAt, date, timeZone));
  const progress = Object.values(state.progress).filter(item => onLocalDate(item.updatedAt, date, timeZone));
  const evidenceFingerprint = createHash('sha256').update(JSON.stringify({ profile: state.profile, sessions, reflections, progress, ...(lessonSessions.length ? { lessonSessions } : {}), ...(practiceAttempts.length ? { practiceAttempts } : {}) })).digest('hex');
  return { sessions, lessonSessions, reflections, progress, practiceAttempts, evidenceFingerprint };
}

export function createApp(options: AppOptions = {}) {
  if ('statePath' in options) throw new Error('Use dbPath for SQLite state; statePath is no longer supported.');
  const app = express();
  const dbPath = options.dbPath ?? process.env.IMPRINT_DB_PATH ?? join(process.cwd(), '.local', 'imprint.sqlite');
  const store = new StateStore(dbPath,
    { legacyPath: options.legacyStatePath ?? process.env.IMPRINT_LEGACY_PATH ?? join(process.cwd(), '.local', 'state.json') });
  app.locals.store = store;
  const preferences = new PreferencesStore(store.db, store.learnerId, () => store.db.prepare('SELECT 1 FROM practice_concepts WHERE learner_id = ? LIMIT 1').get(store.learnerId) !== undefined);
  app.locals.preferences = () => preferences.read();
  const away = new AwayStore(store.db, store.learnerId);
  app.locals.away = away;
  const runtime = options.runtimeFactory?.(store);
  app.locals.modelRuntime = runtime;
  const workspacePath = resolve(options.workspacePath ?? (options.dbPath ? `${options.dbPath}.workspace` : process.env.IMPRINT_WORKSPACE_PATH ?? join(homedir(), '.imprint', 'workspace')));
  const workspace = new PersonalizationWorkspace(store, workspacePath);
  app.locals.workspace = workspace;
  // A spent plan pauses AI work once, with one message, and saved work continues when the limit resets.
  const rawLearningProvider = options.learningConfigured === false ? null : runtime?.learningProvider ?? options.learningProvider;
  const rawPersonalization = runtime?.personalizationProvider ?? options.personalizationProvider;
  const aiPause: AiPauseService = new AiPauseService({
    timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    provider: () => runtime?.settings.selection().provider ?? 'claude',
    probe: async () => {
      const provider = rawLearningProvider ?? rawPersonalization;
      if (!provider) return;
      await provider.run({ instructions: 'Reply with the single word ok.', input: [{ role: 'user', content: [{ type: 'input_text', text: 'ok?' }] }], tools: [], ephemeral: true, executeTool: async () => null });
    },
    resume: async (): Promise<number> => {
      let count: number = await learning.resumePaused(isPausedFailure);
      for (const attempt of libraryStore.readAttempts({}).filter(a => a.status === 'failed' && isPausedFailure(a.error))) {
        try { await practice.retryAttempt(attempt.id); count++; } catch { /* already moving */ }
      }
      for (const document of libraryStore.readLibrary().documents) {
        if (document.status === 'failed' && isPausedFailure(document.error)) { try { library.retryDocument(document.id); count++; } catch { /* already moving */ } }
        for (const mark of libraryStore.readMarks(document.id)) {
          if (mark.recall === 'failed' && isPausedFailure(mark.error)) { try { library.retryMark(mark.id); count++; } catch { /* already moving */ } }
        }
      }
      for (const found of libraryStore.readLearnings().filter(l => l.status === 'failed' && isPausedFailure(l.error))) {
        try { library.retryLearning(found.id); count++; } catch { /* already moving */ }
      }
      return count;
    },
  });
  app.locals.aiPause = aiPause;
  const learning: LearningService = new LearningService(store, rawLearningProvider ? aiPause.guard(rawLearningProvider) : rawLearningProvider, workspace);
  app.locals.learning = learning;
  const assessments = new AssessmentService(store, learning);
  app.locals.assessments = assessments;
  assessments.onReviewed = (assessmentId, submissionId) => learning.reviewAssessment(assessmentId, submissionId);
  void assessments.recover().catch(() => undefined);
  const baseLibrary: LibraryStore = options.libraryStore ?? store.library;
  const epubLayouts = new EpubStore(store.db, store.learnerId);
  const search = options.embedder ? new SearchService(new SearchStore(store.db, store.learnerId), baseLibrary, options.embedder, { sectionStarts: id => sectionStarts(epubLayouts.get(id)),
    links: (learningIds): ReturnType<ConnectionsService['linkedLearnings']> => connections.linkedLearnings(learningIds), retrieval: options.retrieval }) : undefined;
  app.locals.search = search;
  if (search && options.retrieval) {
    const retrieval = options.retrieval;
    app.locals.retrieval = retrieval;
    retrieval.onReady = () => search.retrievalReady();
    void retrieval.start().catch(() => undefined);
  }
  learning.materials = search;
  const threads = new ThreadsService(new ThreadsStore(store.db, store.learnerId), baseLibrary, { messages: async () => (await store.readLearning()).messages, index: search });
  app.locals.threads = threads;
  learning.threads = threads;
  const libraryStore: LibraryStore = search ? { ...baseLibrary, update: work => { const result = baseLibrary.update(work); search.changed(); return result; } } : baseLibrary;
  const scans = options.scanReader ? new ScanService(libraryStore, options.scanReader, id => search?.reindex(id)) : undefined;
  app.locals.scans = scans;
  const epub = new EpubService(epubLayouts, libraryStore, { onAnnotationsChanged: search && ((documentId, annotations) => search.indexAnnotations(documentId, annotations)) });
  const connections = new ConnectionsService(new ConnectionsStore(store.db, store.learnerId), libraryStore, options.learnings ?? libraryStore, {
    search, threads: () => threads.all(), ai: options.connectionsAI ?? (learning.provider ? new ConnectionsAIService(learning) : null), announce: prompt => learning.announceConnection(prompt),
    onConfirmed: connection => void practice.addLinkItem?.(connection)?.catch(() => undefined),
    nameable: ids => {
      const reveal = learningReveal(libraryStore, libraryStore.readLearnings().filter(l => ids.includes(l.id)), localDay(new Date().toISOString(), Intl.DateTimeFormat().resolvedOptions().timeZone));
      return new Set(ids.filter(id => reveal.get(id) === 'shown'));
    } });
  connections.startSweep();
  learning.connections = connections;
  app.locals.connections = connections;
  const voiceStore = new VoiceStore(store.db, store.learnerId);
  const { library, practice } = options.libraryServices ?? (() => {
    const libraryAI = createLibraryAI(learning);
    const practice = new PracticeService(libraryStore, libraryAI, { learningChunkIds: search && (learningId => search.learningChunks(learningId).map(chunk => chunk.id)),
      withLinks: map => connections.withLinks(map), thread: id => threads.all().find(thread => thread.id === id), recording: id => voiceStore.get(id),
      linked: conceptIds => connections.linkedConcepts(conceptIds), finished: ({ sessionId, text, workspaceId }) => void learning.announceReview(sessionId, text, workspaceId).catch(() => undefined),
      preferences: () => ({ ...defaultPreferences, ...preferences.read() }),
      clues: new CluesAIService(learning), sayBack: new SayBackAIService(learning),
      verify: learning.provider ? new VerifyAIService({ solvers: () => [learning.provider], judge: () => learning.provider }) : null,
      ...(search ? { sources: gradingSources(search, id => libraryStore.readLibrary().documents.find(d => d.id === id)?.title) } : {}) });
    return { practice, library: new LibraryService(libraryStore, pdfExtractor, libraryAI, practice, { announce: proposal => learning.announceOrganize(proposal), indexStatuses: search && (() => search.indexStatuses()),
      onAnnotationsChanged: search && ((documentId, annotations) => search.indexAnnotations(documentId, annotations)),
      markChunks: search && (markId => search.markChunks(markId)), learningChunkIds: search && (learningId => search.learningChunks(learningId).map(chunk => chunk.id)),
      onLearningReady: learning => { search?.indexLearning(learning); connections.onLearningReady(learning); }, epub,
      passageThreads: (documentId, fromPage, toPage) => threads.inRange(documentId, fromPage, toPage),
      learningMode: workspaceId => learningModeFor({ ...defaultPreferences, ...preferences.read() }, workspaceId),
      onExtracted: id => scans?.check(id),
      onWorkspaceDeleted: workspaceId => preferences.forgetWorkspace(workspaceId) }) };
  })();
  app.locals.library = library;
  if (practice instanceof PracticeService) preferences.onChange = (before, after) => {
    for (const id of new Set([...Object.keys(before.workspaces), ...Object.keys(after.workspaces)])) {
      const was = before.workspaces[id]?.exam, now = after.workspaces[id]?.exam;
      if (was?.date !== now?.date) practice.examChanged(id, was, now);
    }
  };
  app.locals.practice = practice;
  if (practice instanceof PracticeService) learning.tagQuiz = practice;
  const readPreferences = (): Preferences => ({ ...defaultPreferences, ...preferences.read() });
  const answersAI = options.answersAI ?? (learning.provider ? new AnswersAIService(learning) : null);
  const chapterCache = new Map<string, Promise<Chapter[]>>();
  const chapters = options.chapters ?? (async (documentId: string) => {
    const document = baseLibrary.readLibrary().documents.find(d => d.id === documentId);
    if (document?.format !== 'pdf') return [];
    let found = chapterCache.get(document.fileSha256);
    if (!found) {
      const file = baseLibrary.readFile(document.fileSha256);
      found = file ? pdfChapters(file.data) : Promise.resolve([]);
      chapterCache.set(document.fileSha256, found);
    }
    return found;
  });
  const mindMaps = new MindMapService({ store: new MindMapStore(store.db, store.learnerId), library: libraryStore, ai: answersAI, chapters, connections,
    practice: { bringBack: (conceptIds, timeZone) => practice instanceof PracticeService ? practice.bringBack(conceptIds, timeZone) : 0 } });
  app.locals.mindMaps = mindMaps;
  void Promise.resolve().then(() => mindMaps.recover()).catch(() => undefined);
  const spokenLanguage = async () => (await store.read()).profile.language ?? 'en';
  const voice = options.transcriber && createVoiceService(voiceStore, options.transcriber, spokenLanguage);
  app.locals.voice = voice;
  app.locals.transcribe = voice ? (audio: { mimeType: string; data: Buffer }) => voice.fromAudio(audio) : undefined;
  const agent = practice instanceof PracticeService ? new AgentService(new AgentStore(store.db, store.learnerId), libraryStore, practice, practice.ai, { preferences: readPreferences,
    fallbackTimes: cronTimes(process.env.IMPRINT_CHECKIN_CRON || DEFAULT_CHECKIN_CRON),
    awayReady: () => awayService.ready(), receipt: (checkInId, text) => void learning.announceCheckIn(checkInId, text).catch(() => undefined), ...options.agent }) : undefined;
  app.locals.agent = agent;
  if (agent) app.locals.nextBatch = (({ limit }) => Promise.resolve(agent.awayBatch({ limit }))) satisfies NextBatch;
  const plugins = new PluginsService(new PluginsStore(store.db, store.learnerId), resolve(options.pluginsPath ?? process.env.IMPRINT_PLUGINS_PATH ?? join(dirname(dbPath), 'plugins')), {
    learnings: filter => libraryStore.readLearnings(filter), library: () => ({ ...libraryStore.readLibrary(), workspaces: libraryStore.readWorkspaces() }),
    map: timeZone => Promise.resolve(practice.map(timeZone)) as Promise<PracticeMap>,
    search: search && ((query, { workspaceId, limit }) => search.searchMaterials({ query, workspaceId, limit })),
    ask: createPluginAsk(() => learning.provider) }, packageJson.version);
  app.locals.plugins = plugins;
  const awayBatches = new AwayBatchStore(store.db, store.learnerId);
  const awayDrivers: AwayDriver[] = [new MailChannel(() => away.email(), awayBatches, options.away?.channels?.email), new WhatsAppChannel(() => away.whatsapp(), awayBatches, options.away?.channels?.whatsapp)];
  app.locals.awayDrivers = awayDrivers;
  const fallbackBatch = dueItemsBatch(libraryStore, readPreferences);
  // The voice transcriber and the tutor connection may arrive after start-up; read them when needed.
  const awayService = new AwayService({ batches: awayBatches, drivers: awayDrivers, preferences: () => preferences.read(),
    nextBatch: options.away?.nextBatch ?? (request => (app.locals.nextBatch as NextBatch | undefined ?? fallbackBatch)(request)),
    grader: options.away?.grader ?? practiceGrader(practice), splitter: options.away?.splitter ?? createAnswerSplitter(() => learning.provider),
    transcribe: () => options.away?.transcribe ?? app.locals.transcribe as AwayTranscribe | undefined ?? null, sent: batch => agent?.carried(batch),
    answered: (replyId, text) => void learning.announceAwayReply(replyId, text).catch(() => undefined),
    ...(options.away?.clock ? { clock: options.away.clock } : {}), ...(options.away?.timeZone ? { timeZone: options.away.timeZone } : {}) });
  app.locals.awayService = awayService;
  for (const service of [library, practice]) void Promise.resolve().then(() => service.recover()).catch(() => undefined);
  if (search) void Promise.resolve().then(() => search.recover()).catch(() => undefined);
  if (scans) void Promise.resolve().then(() => scans.recover()).catch(error => console.warn('Scanned pages could not be checked.', error));
  void Promise.resolve().then(() => threads.recover()).catch(() => undefined);
  void Promise.resolve().then(() => epub.recover()).catch(() => undefined);
  void Promise.resolve().then(() => connections.recover()).catch(() => undefined);
  const evidenceOn = (state: AppState, date: string, timeZone: string) => reviewEvidence(state, date, timeZone, practiceAttemptsOn(libraryStore, date, timeZone));
  if (options.learningConfigured !== false) void learning.recover().catch(() => undefined);
  const catalogState = async (): Promise<AppState> => {
    const state = await store.read(), data = await store.readLearning();
    const existing = new Set([...curatedExercises, ...state.generatedExercises].map(e => e.id));
    return { ...state, generatedExercises: [...state.generatedExercises, ...data.exercises.filter(e => !existing.has(e.id) && data.lessons.some(l => l.id === e.moduleId && l.status === 'ready'))] };
  };
  const findModule = async (id: string) => (await store.readLearning()).lessons.find(l => l.id === id && l.status === 'ready') ?? moduleMap.get(id);
  const baseAsk = runtime?.ai ?? options.ai;
  const ai = options.aiConfigured === false ? undefined : createPersonalizedAsk(baseAsk && aiPause.call(baseAsk), rawPersonalization && aiPause.guard(rawPersonalization), workspace, () => learning.personalizationChanged(), store);
  const aiConfigured = options.aiConfigured ?? Boolean(ai);
  const model = options.model ?? process.env.OPENAI_MODEL ?? 'gpt-5.4';
  const dist = options.distPath ?? process.env.IMPRINT_DIST_PATH ?? join(process.cwd(), 'dist');
  const phoneListener = new LanPhoneListener(options.phone?.port ?? Number(process.env.IMPRINT_PHONE_PORT || Number(process.env.PORT ?? 3001) + 10), options.phone?.address);
  const devices = new DevicesService(new DevicesStore(store.db, store.learnerId), { listener: phoneListener, dataDir: dirname(resolve(dbPath)), transcribe: options.transcribe ?? (voice ? samples => voice.fromSamples(samples) : undefined),
    readPage: pageReader(() => learning.provider) });
  phoneListener.attach(phoneApp(devices, { dist, host: () => phoneListener.address() }));
  app.locals.devices = devices;
  void Promise.resolve().then(() => devices.recover()).catch(() => undefined);
  const reviewQueue = new Map<string, Promise<DailyReview>>();
  const tutorQueue = new Map<string, { requestHash: string; task: Promise<Session> }>();
  const lessonQueue = new Map<string, { moduleId: string; message: string; language: 'en' | 'fr'; requestHash: string; task: Promise<LessonSession> }>();
  const moduleLessonQueue = new Map<string, Promise<LessonSession>>();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', req.path.startsWith('/pdfjs/') ? pdfViewerSecurityPolicy : contentSecurityPolicy);
    const host = req.headers.host ?? '';
    const hostname = host.replace(/:\d+$/, '').toLowerCase();
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) return res.status(403).json({ error: 'Loopback access only.' });
    const origin = req.headers.origin;
    if (origin) {
      let allowed = false;
      try { const parsed = new URL(origin); allowed = parsed.protocol === 'http:' && !parsed.username && !parsed.password && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) && (parsed.host.toLowerCase() === host.toLowerCase() || ['3001', '3002', '5173', '5174', '5175'].includes(parsed.port)); } catch { /* invalid origin */ }
      if (!allowed) return res.status(403).json({ error: 'Origin not allowed.' });
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, PATCH, PUT, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use('/api', express.json({ limit: '7mb', type: 'application/json' }));
  app.use('/api/learning', learningRoutes(learning));
  app.use('/api/assessments', assessmentRoutes(assessments));
  app.use('/api/library', threadsRoutes(threads));
  app.use('/api/library', epubRoutes(epub));
  app.use('/api/library', libraryRoutes(library, new DocumentCovers(join(dirname(resolve(dbPath)), 'covers')), scans));
  app.use('/api/practice', practiceRoutes(practice, { typingAnswers: () => readPreferences().typingAnswers }));
  app.use('/api/blocks', blocksRoutes(itemId => practice.itemBlock?.(itemId)));
  app.use('/api/learnings', learningsRoutes(library, query => buildOutline(libraryStore, query)));
  app.use('/api/connections', connectionsRoutes(connections));
  app.use('/api/canvas', canvasRoutes(new CanvasService(new CanvasStore(store.db, store.learnerId), libraryStore, connections)));
  app.use('/api/preferences', preferencesRoutes(preferences));
  app.use('/api/away', awayRoutes(away, {
    email: () => awayDrivers.find(d => d.channel === 'email')!.test(),
    whatsapp: () => awayDrivers.find(d => d.channel === 'whatsapp')!.test(),
  }));
  app.use('/api/data', dataRoutes(new DataService(store.db, { dbPath: store.dbPath, modelPath: resolve(process.env.IMPRINT_MODEL_PATH || join(dirname(store.dbPath), 'models')),
    backupDir: resolve(process.env.IMPRINT_BACKUP_DIR || join(dirname(store.dbPath), 'backups')) }, libraryStore, search)));
  app.use('/api/devices', devicesRoutes(devices));
  app.use('/api/plugins', pluginsRoutes(plugins));
  app.use('/api/mindmaps', mindMapRoutes(mindMaps));
  app.use('/api/answers', answersRoutes({ library: libraryStore, ai: answersAI, preferences: readPreferences }));
  if (voice && options.transcriber) app.use('/api/voice', voiceRoutes(voice, voiceStore, options.transcriber, spokenLanguage, id => voiceStore.handedIn(id)));
  if (search) app.use('/api/search', searchRoutes(search, { ask: new AskService(search, () => learning.provider), withheld: (ids, timeZone) => {
    const reveal = learningReveal(libraryStore, libraryStore.readLearnings().filter(l => ids.includes(l.id)), localDay(new Date().toISOString(), timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone));
    return new Set(ids.filter(id => reveal.get(id) !== 'shown'));
  } }));
  app.use('/api/work', pastWorkRoutes(libraryStore));
  if (agent) app.use('/api/agent', agentRoutes(agent));
  app.get('/api/ai-pause', (_req, res) => { res.json(aiPause.view()); });
  app.post('/api/ai-pause/check', async (_req, res) => { await aiPause.recheck(); res.json(aiPause.view()); });
  const problems = new ProblemLog();
  app.get('/api/problems', (_req, res) => {
    const selection = runtime?.settings.selection();
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ platform: `${process.platform} ${process.arch}`, runtime: `Node ${process.versions.node}`, provider: selection?.provider ?? null, model: selection?.model ?? null, problems: problems.list() } satisfies ProblemsView);
  });
  app.get('/api/health', (_req, res) => res.json({ status: 'ok', aiConfigured, model: runtime?.personalizationProvider?.model ?? model, storage: 'sqlite',
    mainTutor: { configured: Boolean(learning.provider), model: learning.provider?.model ?? null } }));
  app.get('/api/model-settings', async (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!runtime) throw new HttpError(503, 'Model settings are unavailable in this preview.');
    try { res.json(await runtime.settings.view()); }
    catch { throw new HttpError(503, 'Could not load the available models. Check the tutor connections and try again.'); }
  });
  app.patch('/api/model-settings', async (req, res) => {
    if (!runtime) throw new HttpError(503, 'Model settings are unavailable in this preview.');
    try {
      const saved = await runtime.settings.save(req.body);
      learning.events.emit('change'); res.json(saved);
    } catch (error) {
      if (error instanceof ZodError) throw error;
      if (error instanceof LearningProviderError && error.code === 'MODEL_SELECTION') throw new HttpError(400, error.message);
      if (error instanceof LearningProviderError) throw new HttpError(503, error.message);
      throw new HttpError(503, 'Could not save the model choice. Check the tutor connection and try again.');
    }
  });
  app.get('/api/camera/status', async (_req, res) => res.json(await cameraBridge.status()));
  app.post('/api/camera/start', async (_req, res) => {
    try { await cameraBridge.start(); res.json(await cameraBridge.status()); }
    catch (error) { throw new HttpError(503, error instanceof Error ? error.message : 'Could not start the IPEVO camera.'); }
  });
  app.post('/api/camera/stop', (_req, res) => {
    cameraBridge.stop();
    res.json({ running: false, label: 'IPEVO V4K' });
  });
  app.get('/api/camera/frame.jpg', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const frame = cameraBridge.latestFrame();
    const capturedAt = cameraBridge.frameTimestamp();
    if (!frame || !capturedAt || Date.now() - capturedAt > 5000) return res.status(503).json({ error: 'The camera is warming up or stopped. Start the IPEVO preview first.' });
    res.setHeader('X-Frame-Captured-At', String(capturedAt));
    res.type('image/jpeg').send(frame);
  });
  app.get('/api/state', async (_req, res) => res.json(await catalogState()));
  app.get('/api/snapshots/:id', (req, res) => {
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27,36}$/i.test(req.params.id)) throw new HttpError(400, 'Invalid snapshot ID.');
    const snapshot = store.getSnapshot(req.params.id);
    if (!snapshot) throw new HttpError(404, 'Snapshot not found.');
    res.setHeader('Cache-Control', 'private, no-store');
    res.type(snapshot.mimeType).send(snapshot.data);
  });
  app.patch('/api/profile', async (req, res) => {
    const patch = body(profilePatchSchema, req.body);
    const profile = await store.update(state => { state.profile = { ...state.profile, ...patch }; return state.profile; });
    await learning.syncProfile(patch);
    res.json(profile);
  });
  app.put('/api/progress/:exerciseId', async (req, res) => {
    const id = req.params.exerciseId;
    const patch = body(progressPatchSchema, req.body);
    if (patch.exerciseId && patch.exerciseId !== id) throw new HttpError(400, 'Exercise ID does not match the route.');
    const state = await catalogState();
    if (!findExercise(state, id)) throw new HttpError(404, 'Exercise not found.');
    const progress = await store.update(draft => {
      const previous = draft.progress[id];
      const next: Progress = { ...defaultProgress(id), ...previous, ...patch, updatedAt: new Date().toISOString() };
      draft.progress[id] = next;
      return next;
    });
    res.json(progress);
  });
  app.post('/api/exercises/:exerciseId/pages', async (req, res) => {
    const input = body(pageRequestSchema, req.body);
    try { validateImage(input.image); } catch (error) { throw new HttpError(400, (error as Error).message); }
    const catalog = await catalogState();
    const page = await store.update(state => {
      if (!findExercise(catalog, req.params.exerciseId)) throw new HttpError(404, 'Exercise not found.');
      if (state.exercisePages.filter(item => item.exerciseId === req.params.exerciseId).length >= MAX_EXERCISE_PAGES)
        throw new HttpError(400, `This exercise already has ${MAX_EXERCISE_PAGES} saved pages.`);
      const saved = { id: randomUUID(), exerciseId: req.params.exerciseId, createdAt: new Date().toISOString(),
        snapshotId: store.saveSnapshot(input.image) };
      state.exercisePages.push(saved);
      return saved;
    });
    res.status(201).json(page);
  });
  app.delete('/api/exercises/:exerciseId/pages/:pageId', async (req, res) => {
    const catalog = await catalogState();
    await store.update(state => {
      if (!findExercise(catalog, req.params.exerciseId)) throw new HttpError(404, 'Exercise not found.');
      const index = state.exercisePages.findIndex(item => item.id === req.params.pageId && item.exerciseId === req.params.exerciseId);
      if (index < 0) throw new HttpError(404, 'Saved page not found.');
      state.exercisePages.splice(index, 1);
    });
    res.sendStatus(204);
  });
  app.post('/api/lesson-chat', async (req, res) => {
    const input = body(lessonChatRequestSchema, req.body);
    const module = await findModule(input.moduleId);
    if (!module) throw new HttpError(404, 'Module not found.');
    const state = await store.read();
    const saved = state.lessonSessions.find(session => session.id === input.id);
    const pending = lessonQueue.get(input.id);
    const language = input.language ?? saved?.language ?? pending?.language ?? state.profile.language;
    const requestHash = createHash('sha256').update(JSON.stringify({ moduleId: input.moduleId, message: input.message, language, images: input.images ?? [] })).digest('hex');
    const matches = (session: LessonSession) => session.requestHash ? session.requestHash === requestHash
      : !input.images?.length && session.moduleId === input.moduleId && session.requestText === input.message && (session.language ?? language) === language;
    if (saved) {
      if (!matches(saved)) throw new HttpError(409, 'This message ID already belongs to a different lesson request.');
      return res.json(saved);
    }
    if (pending) {
      if (pending.requestHash !== requestHash)
        throw new HttpError(409, 'This message ID already belongs to a different lesson request.');
      return res.json(await pending.task);
    }
    if (!ai) throw new HttpError(503, 'AI tutoring is unavailable. Configure a provider to discuss a lesson.');
    const previous = moduleLessonQueue.get(module.id);
    const task = (async (): Promise<LessonSession> => {
      if (previous) await previous.catch(() => undefined);
      const current = await store.read();
      const currentLesson = (await store.readLearning()).lessons.find(lesson => lesson.id === module.id && lesson.status === 'ready');
      if (!currentLesson) throw new HttpError(409, 'The lesson is being updated. Try again when it is ready.');
      const { id, title, frenchTitle, subject, phase, summary, primer, fiche, revision, objectives, prerequisites } = currentLesson;
      const earlier = recentPhotos(store, current.lessonSessions.filter(session => session.moduleId === module.id).slice(-8).flatMap(session => session.snapshotIds ?? []), input.images ?? []);
      const images = [...earlier.map(photo => photo.image), ...(input.images ?? [])];
      const payload = { imageOrder: [...earlier.map(({ snapshotId }) => ({ source: 'earlier message', snapshotId })), ...(input.images ?? []).map(() => ({ source: 'current message' }))], lesson: { id, title, frenchTitle, subject, phase, summary, primer, fiche, revision, objectives, prerequisites },
        profile: profileDefaults(current.profile), language, languageSource: input.language ? 'explicit request' : 'profile default', learnerMessage: input.message, history: lessonHistory(current, module.id) };
      const raw = await safeAI(ai, 'tutor', lessonInstructions, payload, images.length ? images : undefined);
      const session: LessonSession = { id: input.id, moduleId: module.id, createdAt: new Date().toISOString(),
        requestText: input.message, language, requestHash, response: normalizeLesson(raw) };
      return store.update(draft => {
        const existing = draft.lessonSessions.find(item => item.id === input.id);
        if (existing) {
          if (!matches(existing)) throw new HttpError(409, 'This message ID already belongs to a different lesson request.');
          return existing;
        }
        if (input.images?.length) session.snapshotIds = input.images.map(image => store.saveSnapshot(image));
        draft.lessonSessions.push(session);
        return session;
      });
    })();
    lessonQueue.set(input.id, { moduleId: module.id, message: input.message, language, requestHash, task });
    moduleLessonQueue.set(module.id, task);
    try { res.json(await task); }
    finally {
      if (lessonQueue.get(input.id)?.task === task) lessonQueue.delete(input.id);
      if (moduleLessonQueue.get(module.id) === task) moduleLessonQueue.delete(module.id);
    }
  });
  app.post('/api/tutor', async (req, res) => {
    const input = body(tutorRequestSchema, req.body);
    if (input.mode === 'check' && input.image === undefined && !input.images?.length && !input.pageIds?.length && !input.message?.trim()) throw new HttpError(400, 'Provide a photo or typed work to check.');
    if (input.mode === 'question' && !input.message?.trim()) throw new HttpError(400, 'Write a question for the tutor.');
    if (input.mode === 'chat' && input.image === undefined && !input.images?.length && !input.pageIds?.length && !input.message?.trim()) throw new HttpError(400, 'Write a message or share a photo with the tutor.');
    const id = input.id ?? randomUUID();
    const requestHash = createHash('sha256').update(JSON.stringify({
      exerciseId: input.exerciseId, mode: input.mode, message: input.message ?? '',
      ...(input.images?.length ? { images: input.images } : {}),
      image: input.image ?? null, pageIds: input.pageIds ?? [],
      hintLevel: input.hintLevel ?? null, language: input.language ?? null,
    })).digest('hex');
    const conflict = () => new HttpError(409, 'This message ID already belongs to a different tutor request.');
    const pending = tutorQueue.get(id);
    if (pending) {
      if (pending.requestHash !== requestHash) throw conflict();
      return res.json(await pending.task);
    }
    const task = (async (): Promise<Session> => {
      const saved = (await store.read()).sessions.find(session => session.id === id);
      if (saved) {
        if (saved.requestHash !== requestHash) throw conflict();
        return saved;
      }
      const state = await catalogState();
      const exercise = findExercise(state, input.exerciseId);
      if (!exercise) throw new HttpError(404, 'Exercise not found.');
      const submitted = submittedImages(store, state, exercise.id, input.pageIds, input.image, input.images);
      if (!ai) throw new HttpError(503, 'AI tutoring is unavailable. Configure a provider to request feedback.');
      const earlier = input.mode === 'chat' && !submitted.images.length
        ? recentPhotos(store, state.sessions.filter(session => session.exerciseId === exercise.id).slice(-8).flatMap(session => session.snapshotIds ?? (session.snapshotId ? [session.snapshotId] : [])), []) : [];
      const images = [...earlier.map(photo => photo.image), ...submitted.images];
      const payload = { exercise, mode: input.mode, hintLevel: input.hintLevel ?? Math.min(3, (state.progress[exercise.id]?.hintCount ?? 0) + 1),
        language: input.language ?? state.profile.language, languageSource: input.language ? 'explicit request' : 'profile default', learnerMessage: input.message ?? '', history: storedHistory(state, exercise.id),
        imageOrder: [...earlier.map(({ snapshotId }, index) => ({ position: index + 1, source: 'earlier message', snapshotId, description: 'Previously submitted photo, for this follow-up question.' })), ...submitted.imageOrder] };
      const raw = await safeAI(ai, 'tutor', tutorInstructions(input.mode), payload,
        images.length > 1 ? images : images[0]);
      const response = normalizeTutor(raw, input.mode, exercise, Boolean(submitted.images.length || input.message?.trim()), payload.language);
      return store.update(draft => {
        const existing = draft.sessions.find(session => session.id === id);
        if (existing) {
          if (existing.requestHash !== requestHash) throw conflict();
          return existing;
        }
        const previous = draft.progress[exercise.id];
        draft.progress[exercise.id] = { ...defaultProgress(exercise.id), ...previous, updatedAt: new Date().toISOString(),
          hintCount: (previous?.hintCount ?? 0) + (input.mode === 'hint' ? 1 : 0),
          lastScore: response.score ?? previous?.lastScore ?? null };
        const snapshotIds = [...submitted.snapshotIds, ...(input.image !== undefined ? [store.saveSnapshot(input.image)] : []), ...(input.images ?? []).map(image => store.saveSnapshot(image))];
        const session: Session = { id, requestHash, createdAt: new Date().toISOString(), exerciseId: exercise.id, mode: input.mode,
          requestText: input.message ?? '', response, ...(snapshotIds.length ? { snapshotId: snapshotIds.at(-1), snapshotIds } : {}) };
        draft.sessions.push(session);
        return session;
      });
    })();
    tutorQueue.set(id, { requestHash, task });
    try { res.json(await task); }
    finally { if (tutorQueue.get(id)?.task === task) tutorQueue.delete(id); }
  });
  app.post('/api/reflections', async (req, res) => {
    const input = body(reflectionRequestSchema, req.body);
    const state = await catalogState();
    if (!findExercise(state, input.exerciseId)) throw new HttpError(404, 'Exercise not found.');
    const id = input.id ?? randomUUID();
    const requestHash = createHash('sha256').update(JSON.stringify({
      exerciseId: input.exerciseId, confidence: input.confidence, notes: input.notes, pageIds: input.pageIds ?? [], image: input.image ?? null,
    })).digest('hex');
    const { created, progress, reflection } = await store.update(draft => {
      const previous = draft.progress[input.exerciseId];
      const existing = draft.reflections.find(item => item.id === id);
      if (existing) {
        if (existing.requestHash !== requestHash) throw new HttpError(409, 'This ID already belongs to a different reflection.');
        return { created: false, progress: previous, reflection: existing };
      }
      const submitted = submittedImages(store, draft, input.exerciseId, input.pageIds, input.image);
      const progress: Progress = { ...defaultProgress(input.exerciseId), ...previous, status: 'completed', confidence: input.confidence,
        notes: input.notes, updatedAt: new Date().toISOString() };
      draft.progress[input.exerciseId] = progress;
      const snapshotIds = [...submitted.snapshotIds, ...(input.image !== undefined ? [store.saveSnapshot(input.image)] : [])];
      const reflection = { id, requestHash, exerciseId: input.exerciseId, createdAt: progress.updatedAt, confidence: input.confidence,
        notes: input.notes, ...(snapshotIds.length ? { snapshotId: snapshotIds.at(-1), snapshotIds } : {}) };
      draft.reflections.push(reflection);
      return { created: true, progress, reflection };
    });
    // Durable analysis is queued after saving; provider latency cannot delay the reflection.
    void learning.reviewReflection(reflection.id).catch(() => undefined);
    res.status(created ? 201 : 200).json({ progress, reflection });
  });
  app.post('/api/reviews/daily', async (req, res) => {
    const input = body(dailyReviewRequestSchema, req.body);
    try { new Intl.DateTimeFormat('en-US', { timeZone: input.timeZone }); }
    catch { throw new HttpError(400, 'Invalid time zone.'); }
    const key = `${input.date}|${input.timeZone}`;
    const previous = reviewQueue.get(key);
    const task = (async (): Promise<DailyReview> => {
      if (previous) await previous.catch(() => undefined);
      for (let attempt = 0; attempt < 3; attempt++) {
        const state = await store.read();
        const evidence = evidenceOn(state, input.date, input.timeZone);
        if (!evidence.sessions.length && !evidence.lessonSessions.length && !evidence.reflections.length && !evidence.progress.length && !evidence.practiceAttempts.length)
          throw new HttpError(400, 'No study activity was saved for this date.');
        const prior = state.dailyReviews.find(review => review.date === input.date && review.timeZone === input.timeZone);
        if (prior) {
          await workspace.ensureDailyReviewMemory(prior);
          if (prior.evidenceFingerprint === evidence.evidenceFingerprint) {
            if (evidenceOn(await store.read(), input.date, input.timeZone).evidenceFingerprint === evidence.evidenceFingerprint) return prior;
            continue;
          }
        }
        if (!ai) throw new HttpError(503, 'AI daily review is unavailable. The reflection remains saved.');
        const reviewModules = (await store.readLearning()).lessons.filter(l => l.status === 'ready');
        const payload = { date: input.date, timeZone: input.timeZone,
          profile: profileDefaults(state.profile), progress: evidence.progress,
          lessonSessions: evidence.lessonSessions,
          ...(evidence.practiceAttempts.length ? { practiceAttempts: evidence.practiceAttempts } : {}),
          sessions: evidence.sessions.map(({ id, createdAt, exerciseId, mode, requestText, response }) => ({ id, createdAt, exerciseId, mode, requestText, response })),
          reflections: evidence.reflections.map(({ id, createdAt, exerciseId, confidence, notes }) => ({ id, createdAt, exerciseId, confidence, notes })),
          modules: reviewModules.map(({ id, title, subject, phase }) => ({ id, title, subject, phase })) };
        const raw = await safeAI(ai, 'review', reviewInstructions, payload);
        const parsed = reviewOutputSchema.safeParse(raw);
        if (!parsed.success || parsed.data.recommendedModuleIds.some(id => !reviewModules.some(module => module.id === id)))
          throw new HttpError(502, 'The daily review returned invalid recommendations. Try again.');
        const review: DailyReview = { ...parsed.data, id: randomUUID(), date: input.date, timeZone: input.timeZone,
          createdAt: new Date().toISOString(), evidenceFingerprint: evidence.evidenceFingerprint,
          evidenceSessionIds: evidence.sessions.map(item => item.id), evidenceReflectionIds: evidence.reflections.map(item => item.id),
          evidenceLessonSessionIds: evidence.lessonSessions.map(item => item.id) };
        const saved = await store.update(draft => {
          const fresh = evidenceOn(draft, input.date, input.timeZone);
          if (fresh.evidenceFingerprint !== evidence.evidenceFingerprint) return;
          const existing = draft.dailyReviews.find(item => item.date === input.date && item.timeZone === input.timeZone && item.evidenceFingerprint === evidence.evidenceFingerprint);
          if (existing) return existing;
          draft.dailyReviews = draft.dailyReviews.filter(item => item.date !== input.date || item.timeZone !== input.timeZone);
          draft.dailyReviews.push(review);
          return review;
        });
        if (!saved) continue;
        await workspace.ensureDailyReviewMemory(saved);
        // A reflection may arrive during generation; review the newer evidence before replying.
        const latest = await store.read();
        if (evidenceOn(latest, input.date, input.timeZone).evidenceFingerprint !== evidence.evidenceFingerprint)
          continue;
        return saved;
      }
      throw new HttpError(409, 'New work arrived during review. Request the daily review again.');
    })();
    reviewQueue.set(key, task);
    try { res.json(await task); }
    finally { if (reviewQueue.get(key) === task) reviewQueue.delete(key); }
  });
  app.post('/api/exercises/generate', async (req, res) => {
    const input = body(generateRequestSchema, req.body);
    const module = await findModule(input.moduleId);
    if (!module) throw new HttpError(404, 'Module not found.');
    if (!ai) throw new HttpError(503, 'AI exercise generation is unavailable. Configure a provider.');
    const currentState = await store.read();
    const language = currentState.profile.language;
    const examples = (await catalogState()).generatedExercises.concat(curatedExercises).filter(e => e.moduleId === module.id).map(({ title, prompt }) => ({ title, prompt }));
    const proposed = await safeAI(ai, 'generate', generateInstructions, { module, difficulty: input.difficulty, language, examples, profile: profileDefaults(currentState.profile) });
    const parsed = exerciseSchema.safeParse({ ...(proposed as object), id: `generated-${randomUUID()}`, moduleId: module.id, difficulty: input.difficulty, generated: true });
    if (!parsed.success || parsed.data.hints.length !== 3 || parsed.data.rubric.reduce((sum, c) => sum + c.points, 0) !== 10)
      throw new HttpError(502, 'The generated exercise failed quality checks. Try again.');
    let exercise: Exercise;
    try { exercise = normalizeGeneratedMath(parsed.data); }
    catch { throw new HttpError(502, 'The generated exercise has invalid math formatting. Try again.'); }
    const verification = await safeAI(ai, 'verify', verifyInstructions, { exercise, language });
    const verdict = z.object({ valid: z.boolean(), reason: z.string() }).strict().safeParse(verification);
    if (!verdict.success || !verdict.data.valid) throw new HttpError(502, 'The generated exercise could not be verified. Try again.');
    await store.update(state => { state.generatedExercises.push(exercise); });
    res.status(201).json(exercise);
  });
  app.get('/api/export', async (_req, res) => {
    const state = await store.read();
    const { courses, documents } = libraryStore.readLibrary();
    const concepts = libraryStore.readConcepts();
    const libraryExport = { courses, workspaces: libraryStore.readWorkspaces(), documents, proposals: libraryStore.readProposals(), marks: documents.flatMap(document => libraryStore.readMarks(document.id)), learnings: libraryStore.readLearnings(), concepts,
      items: concepts.length ? libraryStore.readItems(concepts.map(concept => concept.id)) : [], attempts: libraryStore.readAttempts({}) };
    res.setHeader('Content-Disposition', 'attachment; filename="imprint-data.json"');
    res.type('application/json').send(JSON.stringify({ ...state, ...(store.readModelSelection() ? { modelSelection: store.readModelSelection() } : {}), preferences: preferences.read(), library: libraryExport }, null, 2));
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }));
  if (existsSync(join(dist, 'index.html'))) {
    app.use(express.static(dist));
    app.use((req, res, next) => { if (req.method !== 'GET') return next(); res.sendFile('index.html', { root: resolve(dist) }); });
  }
  app.use((error: unknown, req: Request, res: Response, _next: (error?: unknown) => void) => {
    if (res.headersSent) return;
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    if (error instanceof PersonalizationError) return res.status(error.status).json({ error: error.message, code: error.code });
    if (error instanceof ZodError) return res.status(400).json({ error: 'Invalid data.' });
    const e = error as { type?: string; status?: number };
    if (e?.type === 'entity.too.large' || e?.status === 413) return res.status(413).json({ error: `Request to ${req.method} ${req.originalUrl.split('?')[0]} exceeds the 7 MB limit.` });
    if (e?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
    const problem = describeProblem(error, `${req.method} ${routeShape(req.originalUrl)}`);
    problems.record(problem);
    console.error('Request failed.', JSON.stringify(problem));
    return res.status(500).json({ error: 'Server could not complete the request.' });
  });
  return app;
}
