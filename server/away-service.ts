import { randomUUID } from 'node:crypto';
import type { AwayBatch, AwayQuestion } from '../shared/away.js';
import type { Preferences } from '../shared/preferences.js';
import { localDay } from '../shared/spacing.js';
import type { AnswerSplitter, Box } from './away-ai.js';
import { cropAnswer, jpegDataUrl, markUp, onPage, readAttachments, type Transcribe } from './away-answers.js';
import type { AwayBatchStore } from './away-batches.js';
import type { AwayDriver, InboundReply } from './away-channel.js';
import type { AwayGrade, AwayGrader } from './away-grader.js';
import { batchMessage, feedbackMessage, replyLine, type Outcome } from './away-message.js';
import { CATCH_UP_MS, slotsAround } from './agent-planner.js';
import { MAX_BATCH, type NextBatch } from './away-plan.js';

export interface AwayDeps {
  batches: AwayBatchStore; drivers: AwayDriver[]; nextBatch: NextBatch; grader: AwayGrader; splitter: AnswerSplitter;
  transcribe: () => Transcribe | null; preferences: () => Preferences;
  clock?: () => Date; timeZone?: string;
  sent?: (batch: AwayBatch) => void;
  /** Answers in a reply were graded: one line for the history. */
  answered?: (replyId: string, text: string) => void;
}

/** The book's spacing is in days; a few hours between batches keeps check-ins from becoming nagging. */
const MIN_GAP_MS = 3 * 3_600_000;
const TICK_MS = 5 * 60_000;
/** A WhatsApp message without a reply context goes to the newest open batch from the last two days. */
const LOOSE_MATCH_MS = 2 * 86_400_000;
const MAX_IMAGES = 4;

type Work = { images: { image: Buffer; page: number; region: Box }[]; text: string[] };

/** Sends due questions by email or WhatsApp and grades the replies in their thread, as a desk answer would be. */
export class AwayService {
  private timer: NodeJS.Timeout | null = null;
  private queue: Promise<void> = Promise.resolve();
  private readonly clock: () => Date;
  readonly timeZone: string;

  constructor(private readonly deps: AwayDeps) {
    this.clock = deps.clock ?? (() => new Date());
    this.timeZone = deps.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  start(intervalMs = TICK_MS) {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
    void this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const driver of this.deps.drivers) driver.stop();
  }

  /** Waits for queued work, for tests and shutdown. */
  settle() { return this.serial(async () => undefined); }

  private serial(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  receive(reply: InboundReply): Promise<void> { return this.serial(() => this.handle(reply)); }

  /** Whether a channel is set up to carry the next batch. */
  ready() { return Boolean(this.driver()); }

  /** WhatsApp first when both are on: it is the one that reaches a phone straight away. */
  private driver() {
    const ready = this.deps.drivers.filter(d => d.ready());
    return ready.find(d => d.channel === 'whatsapp') ?? ready[0];
  }

  tick(): Promise<void> {
    for (const driver of this.deps.drivers) driver.sync(reply => void this.receive(reply));
    return this.serial(() => this.plan());
  }

  private async plan() {
    const driver = this.driver();
    if (!driver) return;
    const now = this.clock();
    const preferences = this.deps.preferences();
    const slot = slotsAround(now, this.timeZone, new Map([['general', preferences.usualTimes]])).filter(s => s.at <= now.getTime()).at(-1);
    if (!slot || now.getTime() - slot.at > CATCH_UP_MS) return;
    const today = localDay(now.toISOString(), this.timeZone);
    const recent = this.deps.batches.recent().filter(b => b.status !== 'failed');
    const limit = MAX_BATCH;
    if (recent[0] && now.getTime() - Date.parse(recent[0].createdAt) < MIN_GAP_MS) return;
    const open = recent.filter(b => b.status === 'sent' || b.status === 'waiting');
    if (open.some(b => b.day === today)) return;
    for (const batch of open) this.deps.batches.put({ ...batch, status: 'rolled' });
    const plan = await this.deps.nextBatch({ limit, today, timeZone: this.timeZone });
    if (!plan?.items.length) return;
    const batch: AwayBatch = { id: randomUUID(), channel: driver.channel, createdAt: now.toISOString(), day: today, area: plan.area,
      questions: plan.items.slice(0, limit).map((item, index) => ({ number: index + 1, itemId: item.itemId, prompt: item.prompt })), status: 'sent', threadIds: [],
      ...(plan.checkInId ? { checkInId: plan.checkInId } : {}) };
    try {
      const sent = await driver.sendBatch(batch, batchMessage({ area: batch.area, items: batch.questions }));
      const stored: AwayBatch = { ...batch, threadIds: sent.threadIds, status: sent.opened ? 'sent' : 'waiting' };
      this.deps.batches.put(stored);
      this.deps.sent?.(stored);
    } catch (error) {
      this.deps.batches.put({ ...batch, status: 'failed' });
      this.deps.batches.setState(`${driver.channel}:error`, error instanceof Error ? error.message : 'Sending failed.');
    }
  }

  private match(reply: InboundReply): AwayBatch | undefined {
    const threaded = this.deps.batches.byThread(reply.channel, reply.threadRefs);
    if (threaded || reply.channel !== 'whatsapp') return threaded;
    const since = this.clock().getTime() - LOOSE_MATCH_MS;
    return this.deps.batches.recent().find(b => b.channel === 'whatsapp' && (b.status === 'sent' || b.status === 'waiting') && Date.parse(b.createdAt) >= since);
  }

  private async handle(reply: InboundReply) {
    if (!this.deps.batches.markSeen(reply.channel, reply.messageId)) return;
    const driver = this.deps.drivers.find(d => d.channel === reply.channel);
    const batch = this.match(reply);
    if (!driver || !batch) return;
    try { await this.answer(reply, driver, batch); }
    catch {
      await driver.reply(batch, reply, { ...feedbackMessage({ outcomes: [], notes: ['Your work is saved, but I couldn\'t check it just now. Reply in this thread again later, or answer at the desk.'], today: batch.day }, batch.area), subject: batchMessage({ area: batch.area, items: batch.questions }).subject, images: [] })
        .catch(() => undefined);
    }
  }

  private async answer(reply: InboundReply, driver: AwayDriver, matched: AwayBatch) {
    let batch = matched;
    const message = batchMessage({ area: batch.area, items: batch.questions });
    if (batch.status === 'waiting') {
      const ids = await driver.sendQuestions(batch, message, reply);
      batch = { ...batch, status: 'sent', threadIds: [...batch.threadIds, ...ids] };
      this.deps.batches.put(batch);
      if (!reply.attachments.length) return;
    }
    const work = await readAttachments(reply.attachments, this.deps.transcribe());
    for (const page of work.pages) this.deps.batches.saveMedia(batch.id, reply.messageId, 'image/jpeg', page);
    for (const audio of work.audio) this.deps.batches.saveMedia(batch.id, reply.messageId, audio.mimeType, audio.data);
    const typed = this.deps.preferences().typingAnswers ? quotedRemoved(reply.text) : '';
    const texts = [...work.transcripts, ...typed ? [typed] : []];
    const open = batch.questions.filter(q => !q.attemptId);
    const say = async (notes: string[], outcomes: { question: AwayQuestion; outcome: Outcome }[] = [], images: { filename: string; data: Buffer }[] = []) => {
      const text = feedbackMessage({ outcomes, notes, today: localDay(this.clock().toISOString(), this.timeZone) }, batch.area);
      const ids = await driver.reply(batch, reply, { ...text, subject: message.subject, images });
      batch = { ...batch, threadIds: [...batch.threadIds, ...ids] };
      this.deps.batches.put(batch);
    };
    if (!open.length) return say(['Every answer in this set is already in.']);
    if (!work.pages.length && !texts.length) {
      if (work.voiceUnavailable) return say(['I can\'t listen to voice notes on this computer yet. Send a photo of your numbered answers instead.']);
      if (work.unreadable) return say(['I couldn\'t open what you sent. Send it as a photo.']);
      return say([replyLine]);
    }

    const answers = new Map<number, Work>(open.map(q => [q.number, { images: [], text: [] }]));
    const pageState = { unreadable: 0, irrelevant: 0 };
    if (work.pages.length) {
      if (open.length === 1) {
        for (const [page, image] of work.pages.entries()) answers.get(open[0].number)!.images.push({ image, page, region: { x: 0, y: 0, w: 1, h: 1 } });
      } else {
        const splits = await this.deps.splitter.pages({ questions: open.map(q => ({ number: q.number, prompt: q.prompt })), images: work.pages.map(jpegDataUrl) });
        for (const [page, split] of splits.entries()) {
          if (!split.readable) { pageState.unreadable++; continue; }
          if (!split.relevant) { pageState.irrelevant++; continue; }
          for (const answer of split.answers) {
            const crop = await cropAnswer(work.pages[page], answer.box);
            answers.get(answer.number)?.images.push({ image: crop.image, page, region: crop.region });
          }
        }
      }
    }
    if (texts.length) {
      const joined = texts.join('\n\n');
      if (open.length === 1) answers.get(open[0].number)!.text.push(joined);
      else {
        const split = await this.deps.splitter.text({ questions: open.map(q => ({ number: q.number, prompt: q.prompt })), text: joined });
        if (split.relevant) for (const answer of split.answers) answers.get(answer.number)?.text.push(answer.text);
      }
    }

    const found = open.filter(q => answers.get(q.number)!.images.length || answers.get(q.number)!.text.length);
    if (!found.length) {
      if (pageState.unreadable === work.pages.length && !texts.length) return say(['I couldn\'t read the photo, so nothing counts against you. Send a clearer one in good light.']);
      if (pageState.unreadable + pageState.irrelevant === work.pages.length && !texts.length) return say(['This doesn\'t look like answers to these questions, so nothing counts against you. Reply with a photo of your numbered answers.']);
      return say(['I couldn\'t tell which answer is which. Write the question number beside each answer and send it again.']);
    }

    const outcomes: { question: AwayQuestion; outcome: Outcome }[] = [];
    const pins = new Map<number, { number: number; box: Box }[]>();
    let nextPin = 1;
    const durationMs = this.clock().getTime() - Date.parse(batch.createdAt);
    for (const question of batch.questions) {
      if (question.attemptId) { outcomes.push({ question, outcome: { kind: 'done' } }); continue; }
      const answer = answers.get(question.number)!;
      if (!answer.images.length && !answer.text.length) { outcomes.push({ question, outcome: { kind: 'not-found' } }); continue; }
      const images = answer.images.slice(0, MAX_IMAGES);
      const attemptId = randomUUID();
      let grade: AwayGrade;
      try {
        grade = await this.deps.grader.grade({ attemptId, itemId: question.itemId, timeZone: this.timeZone, durationMs,
          ...(images.length ? { images: images.map(i => jpegDataUrl(i.image)) } : {}), ...(answer.text.length ? { answerText: answer.text.join('\n\n') } : {}) });
      } catch {
        grade = { attemptId, status: 'failed', missing: [], oneFix: '', errors: [] };
      }
      outcomes.push({ question, outcome: { kind: 'graded', grade, firstPin: nextPin } });
      for (const error of grade.errors.filter(e => e.box)) {
        const source = images[error.image ?? 0] ?? images[0];
        if (source) pins.set(source.page, [...pins.get(source.page) ?? [], { number: nextPin, box: onPage(source.region, error.box!) }]);
        nextPin++;
      }
      if (grade.status === 'complete' && grade.evidence === 'readable' && grade.grade) {
        batch = { ...batch, questions: batch.questions.map(q => q.number === question.number ? { ...q, attemptId: grade.attemptId } : q) };
        this.deps.batches.put(batch);
      }
    }
    const marked = await Promise.all([...pins].sort((a, b) => a[0] - b[0]).map(async ([page, marks], index) => ({ filename: `feedback-${index + 1}.jpg`, data: await markUp(work.pages[page], marks) })));
    const notes = pageState.unreadable ? ['One page was too hard to read; send it again if it had answers on it.'] : [];
    await say(notes, outcomes, marked);
    const graded = outcomes.filter(({ outcome }) => outcome.kind === 'graded' && outcome.grade.status === 'complete' && outcome.grade.evidence === 'readable').length;
    if (graded) this.deps.answered?.(`${batch.id}:${reply.messageId}`, `${batch.area} · ${graded} answered ${batch.channel === 'email' ? 'by email' : 'on WhatsApp'}`);
    if (batch.questions.every(q => q.attemptId)) this.deps.batches.put({ ...batch, status: 'answered' });
  }
}

/** The learner's own words, without the quoted message below them. */
export function quotedRemoved(text: string): string {
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^On .+wrote:$/.test(line.trim()) || /^-{2,}\s*Original Message/i.test(line.trim())) break;
    if (!line.startsWith('>')) lines.push(line);
  }
  return lines.join('\n').trim();
}
