import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import type { AttemptKind, AttemptView, Confidence, FreeRecall, Grade, PracticeOverview, PublicItem, ReviewIdeas, SessionPlan, WeeklyEntry } from '../../../shared/practice';
import { UNSORTED_AREA_ID } from '../../../shared/library';
import { effectiveGrade } from '../../../shared/spacing';
import { insertRelearn } from '../../../shared/session-builder';
import { photoLimitError } from '../../../shared/photos';
import { errorText } from '../../lib/api';
import { isPlan, practiceApi, timeZone, type AttemptBody, type FreeRecallBody, type Plan, type WrittenAnswer } from './practice-api';
import { blockResults } from '../blocks/store';
import { forgetCapture } from '../review/forget-capture';

/*
 * usePractice as a root store (App.tsx called it once and passed it down). Same member names: state values are
 * readonly signals (`practice.runs()`, `practice.overview()`), functions keep their parameters. Bound to SHELL_PRACTICE.
 */

/** retryOf: the missed attempt this card tries again, with prompt when only the wording is new. */
export type QueueEntry = { itemId: string; kind: AttemptKind; attemptId?: string; retryOf?: string; prompt?: string };
export type RunSource = 'mark' | 'practice' | 'weekly' | 'pretest';
export type Run = {
  key: string; source: RunSource; courseId?: string; tag?: string; ideas?: string[]; markId?: string; requestId?: string;
  plan?: Plan; generating: boolean; error: string;
  queue: QueueEntry[]; position: number;
  phase: 'free' | 'question' | 'feedback' | 'summary'; shownAt: number; freeRecallId?: string;
};
export type AttemptRecord = { body: AttemptBody; sent: boolean; tries: number; view?: AttemptView; error?: string };
export type RecallRecord = { body: FreeRecallBody; sent: boolean; tries: number; view?: FreeRecall; error?: string };
/** id: the recall started on the server when the sitting opened, so the ten minutes are timed from there. */
export type Sitting = { courseId: string; startedAt: number; id: string; recallId?: string };
type Store = {
  runs: Record<string, Run>; active: string | null;
  attempts: Record<string, AttemptRecord>; recalls: Record<string, RecallRecord>;
  drafts: Record<string, string>; weekly: Record<string, WeeklyEntry>; weeklyErrors: Record<string, string>;
  sitting?: Sitting; documentCourses: Record<string, string>; removed: Record<string, true>;
};
const empty: Store = { runs: {}, active: null, attempts: {}, recalls: {}, drafts: {}, weekly: {}, weeklyErrors: {}, documentCourses: {}, removed: {} };
const POLL_MS = 3000;
/** Right after an answer is handed in the learner is looking at it, so its grade is asked for more often. */
const FAST_POLL_MS = 1000;
const FAST_POLL_FOR_MS = 60_000;
/** Writing a retry question takes a model call. The browser allows six connections, so these never take the ones answers are saved on. */
const MAX_RETRY_REQUESTS = 2;
const MAX_TRIES = 4;
const attemptKind: Record<RunSource, AttemptKind> = { mark: 'markRecall', practice: 'scheduled', weekly: 'weekly', pretest: 'pretest' };

export const runKey = { mark: (markId: string) => 'mark:' + markId, practice: 'practice', weekly: (courseId: string) => 'weekly:' + courseId, pretest: (sessionId: string) => 'pretest:' + sessionId };
/** Work in progress on one card, keyed by session and question so it never lands on another session's card. */
export const draftKey = (run: Run, position = run.position) => [run.key, run.plan?.id ?? '', position, run.queue[position]?.itemId ?? ''].join(':');
export const recallDraft = (run: Run) => run.key + ':recall';
export const SITTING_DRAFT = 'sitting';
export const SITTING_MS = 10 * 60 * 1000;

export const settled = (view?: AttemptView) => view?.status === 'complete' || view?.status === 'failed';
/** Unchecked work (graded only against Imprint's own working) has no grade yet, like unreadable work. */
export const readable = (view: AttemptView) => (view.evidence ?? 'readable') === 'readable' && !view.unchecked;
export function gradeOf(view?: AttemptView): Grade | undefined {
  return view?.status === 'complete' && readable(view) ? view.override?.grade ?? view.grade : undefined;
}
/** Where the session's rules put a retry, moved past the cards already answered; null when there is none. */
function placeRetry(run: Run, retry: QueueEntry): QueueEntry[] | null {
  const missed = run.queue.findIndex(entry => entry.attemptId === retry.retryOf);
  const placed = insertRelearn(run.queue, missed, retry);
  if (missed < 0 || placed.length === run.queue.length) return null;
  const at = Math.max(placed.indexOf(retry), run.position + (run.phase === 'question' ? 1 : 0));
  return [...run.queue.slice(0, at), retry, ...run.queue.slice(at)];
}
const waitingFor = (view?: AttemptView) => !settled(view) || view?.sayBack?.status === 'pending' || view?.dispute?.status === 'pending' || view?.working === 'pending';
const isAgain = (view?: AttemptView) => !!view && gradeOf(view) !== undefined && effectiveGrade(view) === 'wrong';

@Injectable({ providedIn: 'root' })
export class PracticeStore {
  private readonly _overview = signal<PracticeOverview | null>(null);
  private readonly _overviewError = signal('');
  private readonly store = signal<Store>(empty);
  private readonly inFlight = new Set<string>();
  private readonly retried = new Set<string>();
  private readonly _ideas = signal<ReviewIdeas | null>(null);
  private readonly _ideasError = signal('');
  /** Counts overview loads, so the ideas are fetched once for each. */
  private overviewLoads = 0;
  private readonly retryQueue: { key: string; attemptId: string }[] = [];
  private retryRequests = 0;
  private ideasLoadedFor = -1;
  private handedInAt = 0;
  private resentAt = 0;

  readonly overview = this._overview.asReadonly();
  readonly overviewError = this._overviewError.asReadonly();
  readonly ideas = this._ideas.asReadonly();
  readonly ideasError = this._ideasError.asReadonly();
  readonly due = computed(() => this._overview()?.due ?? 0);
  readonly runs = computed(() => this.store().runs);
  readonly active = computed(() => this.store().active);
  readonly attempts = computed(() => this.store().attempts);
  readonly recalls = computed(() => this.store().recalls);
  readonly drafts = computed(() => this.store().drafts);
  readonly sitting = computed(() => this.store().sitting);
  readonly removed = computed(() => this.store().removed);
  readonly documentCourses = computed(() => this.store().documentCourses);

  private readonly busy = computed(() => {
    const store = this.store();
    return Object.values(store.runs).some(run => run.generating && !!run.markId && !run.error)
      || Object.values(store.attempts).some(record => (!record.sent && !!record.error && record.tries < MAX_TRIES) || (record.sent && waitingFor(record.view)))
      || Object.values(store.recalls).some(record => (!record.sent && !!record.error && record.tries < MAX_TRIES) || record.view?.status === 'pending')
      || Object.values(store.weekly).some(entry => (!!entry.paragraph?.answer && entry.paragraph.comment === undefined)
        || (!!entry.summarySheet && entry.summarySheet.missingLinks === undefined));
  });

  constructor() {
    const onFocus = () => void this.refresh();
    void this.refresh();
    window.addEventListener('focus', onFocus);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', onFocus));

    // A missed answer gets one retry later in the sitting.
    effect(() => {
      const attempts = this.attempts();
      untracked(() => {
        for (const run of Object.values(this.current.runs)) {
          if (run.source === 'pretest') continue;
          for (const entry of run.queue) {
            const attemptId = entry.attemptId;
            if (!attemptId || entry.retryOf || this.retried.has(attemptId) || !isAgain(attempts[attemptId]?.view)) continue;
            this.retried.add(attemptId);
            this.retryQueue.push({ key: run.key, attemptId });
            this.askForRetries();
          }
        }
      });
    });

    effect(onCleanup => {
      if (!this.busy()) return;
      let timer = 0;
      const wait = () => {
        timer = window.setTimeout(() => { this.tick(); wait(); }, Date.now() - this.handedInAt < FAST_POLL_FOR_MS ? FAST_POLL_MS : POLL_MS);
      };
      wait();
      onCleanup(() => window.clearTimeout(timer));
    });
  }

  /** The latest state without tracking it (React's ref.current). */
  private get current() { return untracked(this.store); }
  private update(change: (current: Store) => Store) { this.store.update(change); }
  private patchRun(key: string, change: (run: Run) => Partial<Run>) {
    this.update(current => {
      const run = current.runs[key];
      return run ? { ...current, runs: { ...current.runs, [key]: { ...run, ...change(run) } } } : current;
    });
  }

  readonly refresh = async () => {
    this.overviewLoads++;
    try { this._overview.set(await practiceApi.overview()); this._overviewError.set(''); }
    catch (failure) { this._overviewError.set(errorText(failure)); }
  };

  /** The review list. The last one stays on screen while a newer one loads; without `force`, it loads once per overview. */
  async loadIdeas(force = false) {
    const load = this.overviewLoads;
    if (!force && this.ideasLoadedFor === load) return;
    this.ideasLoadedFor = load;
    try {
      const ideas = await practiceApi.ideas();
      if (this.ideasLoadedFor !== load) return;
      this._ideas.set(ideas); this._ideasError.set('');
    } catch (failure) { if (this.ideasLoadedFor === load) this._ideasError.set(errorText(failure)); }
  }

  private async once(id: string, work: () => Promise<void>) {
    if (this.inFlight.has(id)) return;
    this.inFlight.add(id);
    try { await work(); } finally { this.inFlight.delete(id); }
  }

  private setPlan(key: string, plan: Plan) {
    this.patchRun(key, run => run.plan ? { generating: false, error: '' } : {
      plan, generating: false, error: '', courseId: run.courseId ?? plan.courseId,
      queue: plan.items.map(item => ({ itemId: item.id, kind: attemptKind[run.source] })),
      position: 0, shownAt: Date.now(),
    });
  }

  private loadMark(key: string, markId: string) {
    return this.once('mark:' + markId, async () => {
      try {
        const result = await practiceApi.markSession(markId);
        if (isPlan(result)) this.setPlan(key, result);
        else this.patchRun(key, () => ({ generating: true, error: '' }));
      } catch (failure) { this.patchRun(key, () => ({ generating: false, error: errorText(failure) })); }
    });
  }

  openMark(courseId: string, markId: string) {
    const key = runKey.mark(markId);
    if (!this.current.runs[key]) this.update(current => ({ ...current, runs: { ...current.runs, [key]: {
      key, source: 'mark', courseId, markId, generating: true, error: '',
      queue: [], position: 0, phase: 'free', shownAt: Date.now(),
    } } }));
    if (!this.current.runs[key].plan) void this.loadMark(key, markId);
    return key;
  }

  async retryMark(markId: string) {
    const key = runKey.mark(markId);
    this.patchRun(key, () => ({ generating: true, error: '' }));
    try { await practiceApi.retryMark(markId); void this.loadMark(key, markId); }
    catch (failure) { this.patchRun(key, () => ({ generating: false, error: errorText(failure) })); }
  }

  /** ideas: just these ideas, the ones not yet due answered early. */
  async startSession(source: 'practice' | 'weekly', courseId?: string, tag?: string, ideas?: string[]) {
    const key = source === 'weekly' ? runKey.weekly(courseId!) : runKey.practice;
    const existing = this.current.runs[key];
    this.update(current => ({ ...current, active: key, runs: existing ? current.runs : { ...current.runs, [key]: {
      key, source, courseId, ...(tag ? { tag } : {}), ...(ideas?.length ? { ideas } : {}), requestId: crypto.randomUUID(), generating: true, error: '',
      queue: [], position: 0, phase: 'question', shownAt: Date.now(),
    } } }));
    const run = this.current.runs[key];
    if (run.plan) return;
    this.patchRun(key, () => ({ generating: true, error: '' }));
    await this.once('session:' + run.requestId, async () => {
      try {
        const kind: SessionPlan['kind'] = source === 'weekly' ? 'weekly' : 'practice';
        this.setPlan(key, await practiceApi.createSession({ id: run.requestId!, courseId, ...(run.tag ? { tag: run.tag } : {}), ...(run.ideas ? { conceptIds: run.ideas } : {}), kind }));
        if (source === 'weekly') void this.loadWeekly(courseId!);
      } catch (failure) { this.patchRun(key, () => ({ generating: false, error: errorText(failure) })); }
    });
  }

  /** The agent prepared this session before the learner reads the section; its id is the session's. */
  async startPretest(sessionId: string, courseId?: string) {
    const key = runKey.pretest(sessionId);
    if (!this.current.runs[key]) this.update(current => ({ ...current, active: key, runs: { ...current.runs, [key]: {
      key, source: 'pretest', courseId, requestId: sessionId, generating: true, error: '',
      queue: [], position: 0, phase: 'question', shownAt: Date.now(),
    } } }));
    if (this.current.runs[key].plan) return;
    this.patchRun(key, () => ({ generating: true, error: '' }));
    await this.once('session:' + sessionId, async () => {
      try { this.setPlan(key, await practiceApi.createSession({ id: sessionId, courseId, kind: 'pretest' })); }
      catch (failure) { this.patchRun(key, () => ({ generating: false, error: errorText(failure) })); }
    });
  }

  private sendAttempt(id: string) {
    this.handedInAt = Date.now();
    return this.once('attempt:' + id, async () => {
      const record = this.current.attempts[id];
      if (!record) return;
      try {
        const view = await (record.sent ? practiceApi.retryAttempt(id) : practiceApi.submitAttempt(record.body));
        this.patchAttempt(id, () => ({ sent: true, view: { ...view }, error: undefined }));
      } catch (failure) { this.patchAttempt(id, current => ({ error: errorText(failure), tries: current.tries + 1 })); }
    });
  }

  private patchAttempt(id: string, change: (record: AttemptRecord) => Partial<AttemptRecord>) {
    this.update(current => {
      const record = current.attempts[id];
      return record ? { ...current, attempts: { ...current.attempts, [id]: { ...record, ...change(record) } } } : current;
    });
  }

  /** answer.text replaces the typed draft when given (empty when typing is not allowed). The back shows right after each commit; the grade follows. */
  commit(key: string, confidence: Confidence, images: string[], answer: { text?: string; heard?: string; recordingIds?: string[]; hintUsed?: boolean; clueLevel?: number; earlierPages?: string[] } = {}) {
    const run = this.current.runs[key];
    const entry = run?.queue[run.position];
    if (!run || !entry || entry.attemptId) return;
    const id = crypto.randomUUID();
    const answered = confidence !== 'dont_know';
    const draft = draftKey(run);
    const heard = answered ? answer.heard?.trim() ?? '' : '';
    const text = (answer.text ?? this.current.drafts[draft] ?? '').trim();
    const recordingIds = answered ? answer.recordingIds ?? [] : [];
    const earlierPages = answered ? [...answer.earlierPages ?? []] : [];
    while (earlierPages.length && photoLimitError([...images, ...earlierPages])) earlierPages.shift();
    const block = blockResults.take(draft);
    const prompt = entry.prompt ?? run.plan?.items.find(item => item.id === entry.itemId)?.prompt;
    const body: AttemptBody = {
      id, itemId: entry.itemId, sessionId: run.plan?.id, kind: entry.kind, confidence, ...(prompt ? { prompt } : {}), ...(entry.retryOf ? { retryOf: entry.retryOf } : {}),
      ...(text ? { answerText: text } : {}), ...(heard ? { heard } : {}), ...(images.length ? { images } : {}), ...(earlierPages.length ? { earlierPages } : {}),
      ...(recordingIds.length ? { recordingIds } : {}), ...(block && answered ? { block } : {}),
      ...(answer.clueLevel ? { clueLevel: answer.clueLevel } : {}), hintUsed: answer.hintUsed ?? false, durationMs: Math.max(0, Date.now() - run.shownAt), timeZone: timeZone(),
    };
    this.update(current => {
      const drafts = { ...current.drafts };
      delete drafts[draft];
      const queue = run.queue.map((item, index) => index === run.position ? { ...item, attemptId: id } : item);
      return { ...current, drafts, attempts: { ...current.attempts, [id]: { body, sent: false, tries: 0 } },
        runs: { ...current.runs, [key]: { ...run, queue, position: run.position + 1, phase: 'feedback', shownAt: Date.now() } } };
    });
    void this.sendAttempt(id);
  }

  private askForRetries() {
    while (this.retryRequests < MAX_RETRY_REQUESTS && this.retryQueue.length) {
      const { key, attemptId } = this.retryQueue.shift()!;
      if (!this.current.runs[key]) continue;
      this.retryRequests++;
      void practiceApi.retryQuestion(attemptId)
        .then(({ item }) => { if (item) this.addRetry(key, attemptId, item); }, () => { this.retried.delete(attemptId); })
        .finally(() => { this.retryRequests--; this.askForRetries(); });
    }
  }

  /** The missed idea's one retry in this sitting, after at least five other cards or at the end, never before the card on screen. */
  private addRetry(key: string, attemptId: string, item: PublicItem) {
    this.patchRun(key, run => {
      if (!run.plan || run.queue.some(entry => entry.retryOf === attemptId)) return {};
      const known = run.plan.items.find(candidate => candidate.id === item.id);
      const queue = placeRetry(run, { itemId: item.id, kind: 'relearn', retryOf: attemptId, ...(known && known.prompt !== item.prompt ? { prompt: item.prompt } : {}) });
      return queue ? { queue, plan: known ? run.plan : { ...run.plan, items: [...run.plan.items, item] } } : {};
    });
  }

  continueRun(key: string) {
    this.patchRun(key, run => ({ phase: run.position < run.queue.length ? 'question' : 'summary', shownAt: Date.now() }));
  }

  finish(key: string) {
    const run = this.current.runs[key];
    if (run) run.queue.forEach((_, position) => forgetCapture(draftKey(run, position)));
    this.update(current => {
      const runs = { ...current.runs };
      delete runs[key];
      return { ...current, runs, active: current.active === key ? null : current.active };
    });
    void this.refresh();
  }

  async later(markId: string) {
    await practiceApi.skipMark(markId);
    this.finish(runKey.mark(markId));
  }

  private sendRecall(id: string) {
    this.handedInAt = Date.now();
    return this.once('recall:' + id, async () => {
      const record = this.current.recalls[id];
      if (!record) return;
      try {
        const view = await practiceApi.freeRecall(record.body);
        this.patchRecall(id, () => ({ sent: true, view, error: undefined }));
      } catch (failure) { this.patchRecall(id, current => ({ error: errorText(failure), tries: current.tries + 1 })); }
    });
  }

  private patchRecall(id: string, change: (record: RecallRecord) => Partial<RecallRecord>) {
    this.update(current => {
      const record = current.recalls[id];
      return record ? { ...current, recalls: { ...current.recalls, [id]: { ...record, ...change(record) } } } : current;
    });
  }

  private recallAnswer({ typed, heard, images }: WrittenAnswer) {
    return { ...(typed ? { answerText: typed } : {}), ...(heard ? { heard } : {}), ...(images?.length ? { images } : {}) };
  }
  private addRecall(body: Omit<FreeRecallBody, 'id'>, draft: string, id: string = crypto.randomUUID()) {
    this.update(current => {
      const drafts = { ...current.drafts };
      delete drafts[draft];
      return { ...current, drafts, recalls: { ...current.recalls, [id]: { body: { ...body, id }, sent: false, tries: 0 } } };
    });
    void this.sendRecall(id);
    return id;
  }

  submitMarkRecall(key: string, answer: WrittenAnswer) {
    const run = this.current.runs[key];
    if (!run?.markId || !run.courseId) return;
    const id = this.addRecall({ markId: run.markId, courseId: run.courseId, minimumMinutes: 0, ...this.recallAnswer(answer) }, recallDraft(run));
    this.patchRun(key, () => ({ freeRecallId: id, phase: 'question', shownAt: Date.now() }));
  }

  startSitting(courseId: string) {
    const id = crypto.randomUUID();
    this.update(current => ({ ...current, sitting: { courseId, startedAt: Date.now(), id } }));
    void practiceApi.freeRecall({ id, courseId, minimumMinutes: 10 }).then(started => {
      this.update(current => current.sitting?.id === id ? { ...current, sitting: { ...current.sitting, startedAt: Math.max(current.sitting.startedAt, Date.parse(started.createdAt)) } } : current);
    }, () => undefined);
  }
  readonly submitSitting = (answer: WrittenAnswer) => {
    const sitting = this.current.sitting;
    if (!sitting || Date.now() - sitting.startedAt < SITTING_MS) return;
    const recallId = this.addRecall({ courseId: sitting.courseId, minimumMinutes: 10, ...this.recallAnswer(answer) }, SITTING_DRAFT, sitting.id);
    this.update(current => ({ ...current, sitting: current.sitting && { ...current.sitting, recallId } }));
  };
  readonly closeSitting = () => {
    this.update(current => ({ ...current, sitting: undefined }));
    void this.refresh();
  };

  /** A clearer copy of work Imprint could not read; it is graded again as the same answer. */
  async sendPages(id: string, page: { images: string[]; recordingIds: string[] }) {
    this.handedInAt = Date.now();
    const view = await practiceApi.sendPages(id, { ...(page.images.length ? { images: page.images } : {}), ...(page.recordingIds.length ? { recordingIds: page.recordingIds } : {}) });
    this.patchAttempt(id, () => ({ view }));
  }
  async sayBack(id: string, page: { text: string; heard: string; images: string[]; recordingIds: string[] }) {
    this.handedInAt = Date.now();
    const view = await practiceApi.sayBack(id, { ...(page.text ? { answerText: page.text } : {}), ...(page.heard ? { heard: page.heard } : {}),
      ...(page.images.length ? { images: page.images } : {}), ...(page.recordingIds.length ? { recordingIds: page.recordingIds } : {}) });
    this.patchAttempt(id, () => ({ view }));
  }
  async disagree(id: string, argument: string) {
    const view = await practiceApi.disagree(id, argument);
    this.patchAttempt(id, record => ({ view: { ...record.view, ...view } }));
  }
  /** A turn against Imprint's own working: typed reasons, or a page and a recording. */
  async dispute(id: string, page: { text: string; heard?: string; images?: string[]; recordingIds?: string[] }) {
    const view = await practiceApi.dispute(id, { ...(page.text ? { argument: page.text } : {}), ...(page.heard ? { heard: page.heard } : {}),
      ...(page.images?.length ? { images: page.images } : {}), ...(page.recordingIds?.length ? { recordingIds: page.recordingIds } : {}) });
    this.patchAttempt(id, () => ({ view }));
  }
  async endDispute(id: string) {
    const view = await practiceApi.endDispute(id);
    this.patchAttempt(id, () => ({ view }));
  }
  /** Answers held back on unsettled working, kept as records so their backs poll and can be argued like any other. */
  async loadUndecided(courseId?: string) {
    const cards = await practiceApi.undecided(courseId);
    this.update(current => ({ ...current, attempts: { ...current.attempts, ...Object.fromEntries(cards.map(({ attempt }) => [attempt.id, current.attempts[attempt.id] ?? {
      sent: true, tries: 0, view: attempt,
      body: { id: attempt.id, itemId: attempt.itemId, kind: attempt.kind, confidence: attempt.confidence, prompt: attempt.asked?.prompt, answerText: attempt.answerText,
        recordingIds: attempt.recordingIds, hintUsed: attempt.hintUsed, durationMs: attempt.durationMs, timeZone: attempt.timeZone, ...(attempt.sessionId ? { sessionId: attempt.sessionId } : {}) },
    }])) } }));
    return cards;
  }
  async override(id: string, grade: Grade, reason: string) {
    const view = await practiceApi.override(id, grade, reason);
    this.patchAttempt(id, record => ({ view: { ...record.view, ...view } }));
  }
  private rewriteLocal(itemId: string, prompt: string) {
    this.update(current => ({ ...current, runs: Object.fromEntries(Object.entries(current.runs).map(([key, run]) => [key, run.plan
      ? { ...run, plan: { ...run.plan, items: run.plan.items.map(item => item.id === itemId ? { ...item, prompt } : item) } } : run])) }));
  }
  async fixItem(itemId: string, attemptId: string, change: { prompt?: string; reference?: string }) {
    await practiceApi.patchItem(itemId, change);
    if (change.prompt) this.rewriteLocal(itemId, change.prompt);
    if (change.reference !== undefined) this.patchAttempt(attemptId, record => ({ view: record.view && { ...record.view, reference: change.reference } }));
  }
  async regenerateItem(itemId: string, complaint: string) { await practiceApi.regenerateItem(itemId, complaint); }
  async remove(conceptId: string) {
    await practiceApi.suspend(conceptId);
    this.update(current => ({ ...current, removed: { ...current.removed, [conceptId]: true } }));
  }
  async restore(conceptId: string) {
    await practiceApi.resume(conceptId);
    this.update(current => {
      const removed = { ...current.removed };
      delete removed[conceptId];
      return { ...current, removed };
    });
  }

  loadWeekly(courseId: string) {
    return this.once('weekly:' + courseId, async () => {
      try {
        const entry = await practiceApi.weekly(courseId);
        this.update(current => ({ ...current, weekly: { ...current.weekly, [courseId]: entry }, weeklyErrors: { ...current.weeklyErrors, [courseId]: '' } }));
      } catch (failure) { this.update(current => ({ ...current, weeklyErrors: { ...current.weeklyErrors, [courseId]: errorText(failure) } })); }
    });
  }
  async submitParagraph(courseId: string, draft: string, answer: WrittenAnswer) {
    if (!answer.typed && !answer.heard && !answer.images?.length) return;
    const entry = await practiceApi.paragraph(courseId, answer);
    this.update(current => {
      const drafts = { ...current.drafts };
      delete drafts[draft];
      return { ...current, drafts, weekly: { ...current.weekly, [courseId]: entry } };
    });
  }
  async submitSheet(courseId: string, draft: string, answer: WrittenAnswer) {
    if (!answer.typed && !answer.heard && !answer.images?.length) return;
    const entry = await practiceApi.sheet(courseId, answer);
    this.update(current => {
      const drafts = { ...current.drafts };
      delete drafts[draft];
      return { ...current, drafts, weekly: { ...current.weekly, [courseId]: entry } };
    });
  }

  loadLibrary() {
    return this.once('library', async () => {
      try {
        const library = await practiceApi.library();
        this.update(current => ({ ...current, documentCourses: Object.fromEntries(library.documents.map(document => [document.id, document.courseId ?? UNSORTED_AREA_ID])) }));
      } catch { /* Page links stay hidden until the library answers. */ }
    });
  }

  readonly setDraft = (key: string, value: string) => this.update(current => ({ ...current, drafts: { ...current.drafts, [key]: value } }));
  readonly setActive = (key: string | null) => this.update(current => ({ ...current, active: key }));

  retryAttempt(id: string) { this.patchAttempt(id, () => ({ error: undefined, tries: 0 })); void this.sendAttempt(id); }
  retryRecall(id: string) { this.patchRecall(id, () => ({ error: undefined, tries: 0 })); void this.sendRecall(id); }

  weeklyEntry(courseId: string) { return this.store().weekly[courseId] ?? this._overview()?.weekly.find(entry => entry.courseId === courseId); }
  weeklyError(courseId: string) { return this.store().weeklyErrors[courseId] ?? ''; }
  courseTitle(courseId?: string) { return this._overview()?.courses.find(course => course.courseId === courseId)?.title; }

  private tick() {
    const current = this.current;
    // Unsent answers keep the slower pace, so a short outage does not use up their tries.
    const resend = Date.now() - this.resentAt >= POLL_MS;
    if (resend) this.resentAt = Date.now();
    for (const run of Object.values(current.runs)) if (run.markId && run.generating && !run.plan && !run.error) void this.loadMark(run.key, run.markId);
    const waiting: string[] = [];
    for (const [id, record] of Object.entries(current.attempts)) {
      if (!record.sent && record.error && record.tries < MAX_TRIES) { if (resend) void this.sendAttempt(id); }
      else if (record.sent && waitingFor(record.view)) waiting.push(id);
    }
    if (waiting.length) void this.once('attempts', async () => {
      try {
        const views = await practiceApi.attempts(waiting.slice(0, 50));
        for (const view of views) {
          // Still being checked, nothing new: leave the record alone so the card does not render again.
          if (JSON.stringify(this.current.attempts[view.id]?.view) !== JSON.stringify(view)) this.patchAttempt(view.id, () => ({ view }));
        }
      } catch { /* The next poll asks again. */ }
    });
    for (const [id, record] of Object.entries(current.recalls)) {
      if (!record.sent && record.error && record.tries < MAX_TRIES) { if (resend) void this.sendRecall(id); }
      else if (record.sent && record.view?.status === 'pending') void this.once('recall-view:' + id, async () => {
        try { const view = await practiceApi.getFreeRecall(id); this.patchRecall(id, () => ({ view })); }
        catch { /* The next poll asks again. */ }
      });
    }
    for (const [courseId, entry] of Object.entries(current.weekly)) {
      const paragraphWaiting = !!entry.paragraph?.answer && entry.paragraph.comment === undefined;
      const sheetWaiting = !!entry.summarySheet && entry.summarySheet.missingLinks === undefined;
      if (paragraphWaiting || sheetWaiting) void this.loadWeekly(courseId);
    }
  }
}

/** React's `PracticeState` (the hook's return type). */
export type PracticeState = PracticeStore;
