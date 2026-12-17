import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AgentNotification, AgentOffer, CheckIn, Presence, Pretest, TimeAsk } from '../shared/agent.js';
import type { AwayBatch, AwayBatchPlan } from '../shared/away.js';
import { UNSORTED_AREA_ID, type LibraryDocument } from '../shared/library.js';
import type { Citation } from '../shared/practice.js';
import { defaultPreferences, learningModeFor, type Preferences, type UsualTime } from '../shared/preferences.js';
import { formSeconds } from '../shared/session-builder.js';
import { addDays, daysBetween, localDay } from '../shared/spacing.js';
import { offerKey, type AgentStore } from './agent-store.js';
import { areasText, localMinutes, nextReminderAt, notificationText, offerTime, planCheckIn, variantKey, weeklyDue, weekOf } from './agent-planner.js';
import type { GeneratedItem, LibraryAI, LibraryStore } from './library-contracts.js';
import { publicItem, variantId, type PracticeService } from './practice-service.js';
import { locateQuote } from './quote.js';

export class AgentError extends Error { constructor(public status: number, message: string) { super(message); } }

type Practice = Pick<PracticeService, 'dueItems' | 'addPretest' | 'addVariant' | 'overview'>;
export interface AgentOptions {
  clock?: () => Date;
  preferences?: () => Preferences;
  /** Used until the app reports the learner's own time zone. */
  timeZone?: string;
  tickMs?: number;
  /** Whether an email or WhatsApp channel will carry the next batch. */
  awayReady?: () => boolean;
  /** When questions come for a workspace with no usual times, before the learner picks any; none leaves them waiting in Imprint. */
  fallbackTimes?: UsualTime[];
  /** A batch was delivered: its card in the conversation. */
  receipt?: (checkInId: string, text: string) => void;
}

const PRESENCE_TTL_MS = 2 * 60 * 1000;
const NOTIFY_WITHIN_MS = 6 * 60 * 60 * 1000;
/** [design] Asking for a workspace's usual time, suggest the hour the learner usually reads it; with no reading yet, the general time or this. */
const FALLBACK_SUGGESTION = '18:00';
const VARIANT_EVERY_MS = 60 * 60 * 1000;
const VARIANTS_PER_RUN = 3;
/** [design] A free recall offer stays this many days after the ideas came back; past that it is no longer about that first return. */
const RECALL_OFFER_DAYS = 2;
/** Pretests: two or three questions on the section ahead (spec §6a). */
const PRETEST_QUESTIONS = 3;
const SECTION_PAGES = { fallback: 10, min: 2, max: 20 };
const MIN_PRETEST_TEXT = 400, MAX_PRETEST_TEXT = 60_000;

const zone = z.string().min(1).max(100).refine(tz => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown time zone.');
const presenceSchema = z.object({ state: z.enum(['idle', 'reading', 'studying', 'reviewing']), timeZone: zone }).strict();
const pretestSchema = z.object({ workspaceId: z.string().min(1).max(200), timeZone: zone }).strict();

/** The server-side loop that does the remembering: it delivers due questions at the learner's usual times, prepares pretests and freshens questions the learner keeps missing. */
export class AgentService {
  private readonly clock: () => Date;
  private readonly preferences: () => Preferences;
  private zone: string;
  private presenceState: { state: Presence; at: number } = { state: 'idle', at: 0 };
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private lastVariantRun = 0;
  private lastTickAt: number | null = null;
  private heldSlotAt: number | null = null;
  private readonly generating = new Set<string>();
  private stopped = false;

  constructor(private readonly store: AgentStore, private readonly library: LibraryStore, private readonly practice: Practice, private readonly ai: LibraryAI | null,
    private readonly options: AgentOptions = {}) {
    this.clock = options.clock ?? (() => new Date());
    this.preferences = options.preferences ?? (() => defaultPreferences);
    this.zone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  start() {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => void this.tick(), this.options.tickMs ?? 60_000);
    this.timer.unref();
    setImmediate(() => void this.tick());
  }
  stop() { this.stopped = true; clearInterval(this.timer); }

  presence(raw: unknown) {
    const { state, timeZone } = presenceSchema.parse(raw);
    this.zone = timeZone;
    this.presenceState = { state, at: this.clock().getTime() };
  }
  private currentPresence(): Presence {
    return this.clock().getTime() - this.presenceState.at < PRESENCE_TTL_MS ? this.presenceState.state : 'idle';
  }

  // Check-ins

  async tick(): Promise<CheckIn | null> {
    if (this.ticking || this.stopped) return null;
    this.ticking = true;
    try {
      const sent = this.planCheckIn();
      await this.raiseOffers().catch(() => undefined);
      void this.freshenQuestions().catch(() => undefined);
      return sent;
    } finally { this.ticking = false; }
  }

  private planCheckIn(): CheckIn | null {
    const now = this.clock(), timeZone = this.zone, preferences = this.preferences();
    const today = localDay(now.toISOString(), timeZone);
    const open = this.settleOpen();
    const concepts = new Map(this.library.readConcepts({ status: 'active' }).map(c => [c.id, c]));
    const workspaceOf = new Map(this.library.readLibrary().documents.flatMap(d => d.workspaceId ? [[d.id, d.workspaceId] as const] : []));
    const due = this.practice.dueItems(timeZone).map(d => ({ ...d, workspace: workspaceOf.get(concepts.get(d.conceptId)?.documentId ?? '') ?? '' }));
    this.askForTimes(due.map(d => d.workspace), preferences);
    const timings = new Map([...new Set(due.map(d => d.workspace))].map(workspace => [workspace, usualTimesFor(workspace, preferences, this.options.fallbackTimes)]));
    const delivered = this.store.latestCheckIn()?.slotAt;
    const lastTickAt = this.lastTickAt;
    this.lastTickAt = now.getTime();
    const decision = planCheckIn({ now, timeZone, presence: this.currentPresence(), timings, candidates: due,
      deliveredSlotAt: delivered ? Date.parse(delivered) : null, lastTickAt, heldSlotAt: this.heldSlotAt });
    if (!decision.send && decision.reason === 'busy') this.heldSlotAt = decision.hold;
    if (!decision.send) return null;
    this.heldSlotAt = null;
    const chosen = due.filter(d => decision.itemIds.includes(d.itemId));
    const checkIn: CheckIn = { id: randomUUID(), createdAt: now.toISOString(), day: today, timeZone,
      courseIds: [...new Set(chosen.map(d => d.courseId))], itemIds: decision.itemIds,
      workspaceIds: [...new Set(chosen.flatMap(d => d.workspace ? [d.workspace] : []))], conceptIds: [...new Set(chosen.map(d => d.conceptId))],
      slotAt: new Date(decision.slotAt).toISOString(), channel: decision.atBreak || !preferences.notifications ? 'conversation' : 'desktop',
      minutes: this.estimatedMinutes(decision.itemIds, concepts, today), answeredItemIds: [], status: 'open' };
    if (open) this.store.putCheckIn({ ...open, status: 'rolled', rolledInto: checkIn.id });
    this.store.putCheckIn(checkIn);
    if (!this.options.awayReady?.()) this.options.receipt?.(checkIn.id, `${areasText(this.areaTitles(checkIn.courseIds))} · about ${checkIn.minutes} min`);
    return checkIn;
  }

  private estimatedMinutes(itemIds: string[], concepts: ReadonlyMap<string, unknown>, today: string): number {
    const items = this.library.readItems([...concepts.keys()]);
    const seconds = formSeconds(items, this.library.readAttempts({ sinceDay: addDays(today, -60) }));
    const forms = new Map(items.map(item => [item.id, item.form]));
    const total = itemIds.reduce((sum, id) => sum + (forms.has(id) ? seconds[forms.get(id)!] : 0), 0);
    return Math.max(1, Math.round(total / 60));
  }

  /** The first time a workspace without its own usual time has ideas due, it is asked about once. */
  private askForTimes(workspaces: string[], preferences: Preferences) {
    const asked = new Set(this.store.timeAsks().map(a => a.workspaceId));
    for (const workspaceId of new Set(workspaces)) {
      if (!workspaceId || asked.has(workspaceId) || preferences.workspaces[workspaceId]) continue;
      this.store.addTimeAsk({ workspaceId, suggested: this.suggestedTime(workspaceId, preferences), createdAt: this.clock().toISOString() });
    }
  }

  private suggestedTime(workspaceId: string, preferences: Preferences): string {
    const read = this.library.readLibrary().documents.filter(d => d.workspaceId === workspaceId).flatMap(d => this.library.readMarks(d.id))
      .map(mark => localMinutes(new Date(mark.createdAt), mark.timeZone)).sort((a, b) => a - b);
    if (!read.length) return preferences.usualTimes[0]?.time ?? FALLBACK_SUGGESTION;
    const minutes = Math.round(read[read.length >> 1] / 30) * 30 % (24 * 60);
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  }

  timeAsks(): TimeAsk[] {
    const chosen = this.preferences().workspaces;
    return this.store.timeAsks().filter(ask => !chosen[ask.workspaceId]);
  }

  private areaTitles(courseIds: string[]) {
    const titles = new Map(this.library.readLibrary().courses.map(c => [c.id, c.title]));
    return courseIds.map(id => id === UNSORTED_AREA_ID ? 'Unsorted' : titles.get(id) ?? '').filter(Boolean);
  }

  /** The open check-in, for email or WhatsApp, once; never while the learner is reading or answering. */
  awayBatch({ limit }: { limit: number }): AwayBatchPlan | null {
    if (this.currentPresence() !== 'idle') return null;
    const open = this.settleOpen();
    if (!open || open.away) return null;
    const concepts = new Map(this.library.readConcepts({ status: 'active' }).map(c => [c.id, c]));
    const titles = new Map(this.library.readLibrary().courses.map(c => [c.id, c.title]));
    const wanted = new Set(open.itemIds);
    const items = this.library.readItems([...concepts.keys()]).filter(item => wanted.has(item.id))
      .sort((a, b) => open.itemIds.indexOf(a.id) - open.itemIds.indexOf(b.id)).slice(0, limit).flatMap(item => {
        const concept = concepts.get(item.conceptId);
        return concept ? [{ itemId: item.id, prompt: publicItem(item, concept, titles.get(concept.courseId) ?? '').prompt }] : [];
      });
    return items.length ? { checkInId: open.id, area: areasText(this.areaTitles(open.courseIds)) || 'Your questions', items } : null;
  }

  /** An away channel sent the batch: the check-in is not sent again, and the history gets its receipt. */
  carried(batch: AwayBatch) {
    const checkIn = batch.checkInId ? this.store.checkIns().find(c => c.id === batch.checkInId) : undefined;
    if (!checkIn) return;
    this.store.putCheckIn({ ...checkIn, away: batch.channel });
    const by = batch.channel === 'email' ? 'by email' : 'on WhatsApp';
    this.options.receipt?.(checkIn.id, `${batch.area} · ${batch.questions.length === 1 ? '1 question' : `${batch.questions.length} questions`} ${by}`);
  }

  /** The open batch, with the questions answered since it was delivered; answered once all of them are. */
  private settleOpen(): CheckIn | null {
    const open = this.store.checkIns({ status: 'open' }).at(-1) ?? null;
    if (!open) return null;
    const asked = new Set(open.itemIds), before = open.answeredItemIds ?? [];
    const answered = new Set([...before, ...this.library.readAttempts({ sinceDay: open.day })
      .filter(a => asked.has(a.itemId) && a.createdAt >= open.createdAt && a.kind !== 'pretest').map(a => a.itemId)]);
    if (answered.size === before.length && open.answeredItemIds) return open;
    const settled: CheckIn = { ...open, answeredItemIds: [...answered], status: answered.size >= asked.size ? 'answered' : 'open' };
    this.store.putCheckIn(settled);
    return settled.status === 'open' ? settled : null;
  }

  current(): { checkIn: CheckIn | null; offers: AgentOffer[]; timeAsks: TimeAsk[] } {
    return { checkIn: this.settleOpen(), offers: this.openOffers(), timeAsks: this.timeAsks() };
  }

  /** The learner opened the batch, from its notification or its card. */
  opened(id: string): CheckIn {
    const checkIn = this.store.checkIns().find(c => c.id === id);
    if (!checkIn) throw new AgentError(404, 'Check-in not found.');
    if (checkIn.openedAt) return checkIn;
    const opened = { ...checkIn, openedAt: this.clock().toISOString() };
    this.store.putCheckIn(opened);
    return opened;
  }

  /** The open batch, if it was pushed and no desktop surface has shown it yet. Offers are never pushed. */
  /** When the next check-in is planned, for the operating system to wake Imprint; null when nothing would be pushed. */
  nextReminder(): { at: string | null } {
    const preferences = this.preferences(), zone = this.zone;
    if (!preferences.notifications) return { at: null };
    const workspaceOf = new Map(this.library.readLibrary().documents.flatMap(d => d.workspaceId ? [[d.id, d.workspaceId] as const] : []));
    const due = this.library.readConcepts({ status: 'active' }).map(c => ({ workspace: workspaceOf.get(c.documentId ?? '') ?? '', dueDay: c.schedule.dueDay }));
    const timings = new Map([...new Set(due.map(d => d.workspace))].map(workspace => [workspace, usualTimesFor(workspace, preferences, this.options.fallbackTimes)]));
    const at = nextReminderAt({ now: this.clock(), timeZone: zone, timings, due, dayOf: at => localDay(new Date(at).toISOString(), zone) });
    return { at: at === null ? null : new Date(at).toISOString() };
  }

  notifications(): AgentNotification[] {
    const preferences = this.preferences();
    if (!preferences.notifications) return [];
    const open = this.settleOpen();
    if (!open || open.channel !== 'desktop' || open.claimedAt || this.clock().getTime() - Date.parse(open.createdAt) > NOTIFY_WITHIN_MS) return [];
    const titles = new Map(this.library.readWorkspaces().map(w => [w.id, w.title]));
    const names = preferences.notificationWorkspace ? (open.workspaceIds ?? []).flatMap(id => titles.get(id) ?? []) : [];
    const path = open.courseIds.length === 1 ? '/review?course=' + encodeURIComponent(open.courseIds[0]) : '/review?start=1';
    return [{ id: open.id, title: notificationText(open.minutes ?? 1, names), body: '', path, createdAt: open.createdAt }];
  }

  // Offers

  /** On the learner's Friday, the week in a paragraph; when a workspace's ideas first come back a day or more after reading, ten minutes writing what they remember. Each once. */
  private async raiseOffers() {
    const now = this.clock(), today = localDay(now.toISOString(), this.zone);
    if (!offerTime({ now, presence: this.currentPresence(), lastOfferAt: this.store.offers().at(-1)?.createdAt ?? null })) return;
    const open = this.openOffers();
    const raised = this.store.offerKeys();
    const candidates: Omit<AgentOffer, 'id' | 'createdAt' | 'day' | 'status'>[] = [...this.recallOffers(today), ...await this.weeklyOffer(today)].filter(o => !raised.has(offerKey(o)));
    for (const offer of candidates) if (!open.some(o => offerKey(o) === offerKey(offer)))
      this.store.putOffer({ ...offer, id: randomUUID(), createdAt: now.toISOString(), day: today, status: 'open' });
  }

  private async weeklyOffer(today: string) {
    if (!weeklyDue(today)) return [];
    const week = weekOf(today);
    const courseIds = (await this.practice.overview(this.zone)).weekly.filter(entry => entry.weekOf === week && !entry.paragraph?.answer).map(entry => entry.courseId);
    return courseIds.length ? [{ kind: 'weekly' as const, courseIds, weekOf: week }] : [];
  }

  /** A workspace whose ideas have come back for the first time since the day they were read. */
  private recallOffers(today: string) {
    const documents = new Map(this.library.readLibrary().documents.map(d => [d.id, d]));
    const found = new Map<string, Omit<AgentOffer, 'id' | 'createdAt' | 'day' | 'status'>>();
    for (const concept of this.library.readConcepts({ status: 'active', dueOnOrBefore: today })) {
      const readOn = concept.createdDay ?? localDay(concept.createdAt, this.zone);
      const document = concept.documentId ? documents.get(concept.documentId) : undefined;
      if (!document || readOn >= today || (concept.schedule.lastDay !== null && concept.schedule.lastDay > readOn)) continue;
      const offer = { kind: 'recall' as const, courseIds: [concept.courseId], ...(document.workspaceId ? { workspaceId: document.workspaceId } : { documentId: document.id }) };
      if (!found.has(offerKey(offer))) found.set(offerKey(offer), offer);
    }
    return [...found.values()];
  }

  /** Open offers, after closing those the learner has done or that have run their course. */
  private openOffers(): AgentOffer[] {
    const today = localDay(this.clock().toISOString(), this.zone);
    return this.store.offers({ status: 'open' }).flatMap(offer => {
      const status = this.offerStatus(offer, today);
      if (status === 'open') return [offer];
      this.store.putOffer({ ...offer, status });
      return [];
    });
  }

  private offerStatus(offer: AgentOffer, today: string): AgentOffer['status'] {
    if (offer.kind === 'weekly') {
      if (offer.weekOf !== weekOf(today)) return 'expired';
      return offer.courseIds.every(courseId => this.library.readWeekly(courseId, offer.weekOf!)?.paragraph?.answer) ? 'done' : 'open';
    }
    if (offer.courseIds.some(courseId => this.library.readFreeRecalls({ courseId }).some(r => !r.markId && r.createdAt >= offer.createdAt))) return 'done';
    return daysBetween(offer.day, today) > RECALL_OFFER_DAYS ? 'expired' : 'open';
  }

  claim(id: string): { claimed: boolean } {
    return { claimed: this.store.claim(id, this.clock().toISOString()) };
  }

  /** Ideas due by tomorrow get their fresh wording ahead of the review: a method comes back as a new problem, an idea missed again and again from a new angle,
   * each grounded in its own passages, so the learner works the idea rather than the words. */
  private async freshenQuestions() {
    const now = this.clock();
    if (!this.ai || now.getTime() - this.lastVariantRun < VARIANT_EVERY_MS) return;
    this.lastVariantRun = now.getTime();
    const tomorrow = addDays(localDay(now.toISOString(), this.zone), 1);
    const due = this.library.readConcepts({ status: 'active', dueOnOrBefore: tomorrow }).sort((a, b) => a.schedule.dueDay.localeCompare(b.schedule.dueDay));
    let made = 0;
    for (const concept of due) {
      if (this.stopped || made >= VARIANTS_PER_RUN) return;
      const items = this.library.readItems([concept.id]);
      const lastAsked = this.library.readAttempts({ conceptId: concept.id }).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)?.itemId;
      const form = (items.find(i => i.id === lastAsked) ?? items[0])?.form;
      const key = form && variantKey(concept.schedule, form);
      if (!key || items.some(i => i.id === variantId(concept.id, key))) continue;
      made++;
      await this.practice.addVariant(concept.id, key).catch(() => null);
    }
  }

  // Pretests

  /** Starts a pretest on the section ahead in the workspace's current book, or returns the one already made for it. */
  async pretest(raw: unknown): Promise<Pretest | null> {
    const { workspaceId, timeZone } = pretestSchema.parse(raw);
    const ahead = this.sectionAhead(workspaceId);
    if (!ahead) return null;
    const existing = this.store.pretests({ documentId: ahead.document.id }).find(p => p.fromPage === ahead.fromPage);
    const retry = existing && (existing.status === 'failed' || (existing.status === 'generating' && !this.generating.has(existing.id)));
    if (existing && !retry) return this.withProgress(existing);
    if (!this.ai) throw new AgentError(503, 'Connect a model in Settings to prepare questions.');
    const pretest: Pretest = existing ? { ...existing, status: 'generating' } : { id: randomUUID(), documentId: ahead.document.id, courseId: ahead.document.courseId ?? UNSORTED_AREA_ID, workspaceId,
      fromPage: ahead.fromPage, toPage: ahead.toPage, createdAt: this.clock().toISOString(), status: 'generating', sessionId: randomUUID(), count: 0 };
    delete pretest.error;
    this.store.putPretest(pretest);
    void this.generatePretest(pretest, timeZone);
    return pretest;
  }

  pretests(workspaceId: string): Pretest[] {
    const documents = new Set(this.library.readLibrary().documents.filter(d => d.workspaceId === workspaceId).map(d => d.id));
    return this.store.pretests().filter(p => documents.has(p.documentId)).map(p => this.withProgress(p)).filter(p => p.status === 'ready' || p.status === 'generating');
  }

  skip(id: string): Pretest {
    const pretest = this.store.pretest(id);
    if (!pretest) throw new AgentError(404, 'Pretest not found.');
    const next: Pretest = { ...this.withProgress(pretest), status: 'skipped' };
    if (pretest.status === 'ready') this.store.putPretest(next);
    return next;
  }

  async settle() { while (this.generating.size) await new Promise(resolve => setTimeout(resolve, 10)); }

  /** The pages after the furthest mark in the workspace's most recently marked book, about as long as the learner's usual sections. */
  private sectionAhead(workspaceId: string): { document: LibraryDocument; fromPage: number; toPage: number } | null {
    const read = this.library.readLibrary().documents.filter(d => d.workspaceId === workspaceId && d.status === 'ready').flatMap(document => {
      const marks = this.library.readMarks(document.id).filter(m => m.kind === 'new');
      return marks.length ? [{ document, marks, last: marks.map(m => m.createdAt).sort().at(-1)! }] : [];
    }).sort((a, b) => b.last.localeCompare(a.last))[0];
    if (!read) return null;
    const furthest = Math.max(...read.marks.map(m => m.section.toPage));
    if (furthest >= read.document.pageCount) return null;
    const lengths = read.marks.map(m => m.section.toPage - m.section.fromPage + 1).sort((a, b) => a - b);
    const typical = lengths.length ? lengths[Math.floor(lengths.length / 2)] : SECTION_PAGES.fallback;
    const span = Math.min(SECTION_PAGES.max, Math.max(SECTION_PAGES.min, typical));
    return { document: read.document, fromPage: furthest + 1, toPage: Math.min(read.document.pageCount, furthest + span) };
  }

  private async generatePretest(pretest: Pretest, timeZone: string) {
    this.generating.add(pretest.id);
    try {
      const pages = this.library.readPages(pretest.documentId, pretest.fromPage, pretest.toPage).filter(p => p.text.trim());
      const sectionText = pages.map(p => p.text).join('\n\n').slice(0, MAX_PRETEST_TEXT);
      if (sectionText.length < MIN_PRETEST_TEXT) return this.store.putPretest({ ...pretest, status: 'empty' });
      const course = this.library.readLibrary().courses.find(c => c.id === pretest.courseId);
      const workspace = pretest.workspaceId ? this.library.readWorkspaces().find(w => w.id === pretest.workspaceId) : undefined;
      const generated = await this.ai!.generateItems({ ...(course?.goal ? { courseGoal: course.goal } : {}), ...(workspace?.goal ? { workspaceGoal: workspace.goal } : {}), learningMode: learningModeFor(this.preferences(), pretest.workspaceId), sectionText, existingConcepts: [], typeRegistry: [], maxConcepts: PRETEST_QUESTIONS });
      if (this.stopped) return;
      const document = this.library.readLibrary().documents.find(d => d.id === pretest.documentId);
      const located = firstPerConcept(generated).flatMap(item => {
        const page = locateQuote(item.sourceQuote, pages);
        if (page === null) return [];
        const citation: Citation = { label: `${document?.title ?? 'Book'} · p. ${page}`, ...(document?.courseId ? { courseId: document.courseId } : {}), documentId: pretest.documentId, page, source: 'book' };
        return [{ item, citation }];
      }).slice(0, PRETEST_QUESTIONS);
      if (!located.length) return this.store.putPretest({ ...pretest, status: 'empty' });
      const plan = this.practice.addPretest({ id: pretest.id, sessionId: pretest.sessionId, courseId: pretest.courseId, documentId: pretest.documentId, timeZone,
        items: located.map(l => l.item), citations: located.map(l => l.citation) });
      this.store.putPretest({ ...pretest, status: 'ready', count: plan.itemIds.length });
    } catch (error) {
      if (!this.stopped) this.store.putPretest({ ...pretest, status: 'failed', error: error instanceof Error ? error.message.slice(0, 500) : 'Could not prepare questions.' });
    } finally { this.generating.delete(pretest.id); }
  }

  /** answered once any question has an attempt; read once its section is marked and the questions joined the schedule. */
  private withProgress(pretest: Pretest): Pretest {
    if (pretest.status !== 'ready' && pretest.status !== 'skipped' && pretest.status !== 'answered') return pretest;
    const concepts = this.library.readConcepts({ documentId: pretest.documentId }).filter(c => c.sourceKind === 'pretest' && c.sourceId === pretest.id);
    if (concepts.length && concepts.every(c => c.suspendReason !== 'unread')) return { ...pretest, status: 'read' };
    if (pretest.status === 'skipped') return pretest;
    const answered = concepts.some(c => this.library.readAttempts({ conceptId: c.id }).some(a => a.kind === 'pretest'));
    return answered ? { ...pretest, status: 'answered' } : pretest;
  }
}

function firstPerConcept(items: GeneratedItem[]): GeneratedItem[] {
  const seen = new Set<string>();
  return items.filter(item => { const key = item.conceptTitle.trim().toLowerCase(); return !seen.has(key) && seen.add(key); });
}

/** A workspace's own usual times, or the general ones; none for a workspace whose questions only wait in Imprint. */
function usualTimesFor(workspaceId: string, preferences: Preferences, fallback: UsualTime[] = []) {
  const own = workspaceId ? preferences.workspaces[workspaceId] : undefined;
  if (own?.send === 'inApp') return [];
  if (own?.times?.length) return own.times;
  return preferences.usualTimes.length ? preferences.usualTimes : fallback;
}
