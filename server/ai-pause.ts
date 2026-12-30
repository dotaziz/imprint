import { randomUUID } from 'node:crypto';
import { addDays } from '../shared/spacing.js';
import type { AiPause, AiPauseView, SignInNeeded } from '../shared/ai-pause.js';
import { zonedTime } from './agent-planner.js';
import { LearningProviderError, type LearningAgentProvider } from './learning-provider.js';

/**
 * When the learner's plan runs out mid-work, Imprint says so once, holds new AI work instead of failing it one piece at a time,
 * and finishes what failed once the limit resets. Every failure while paused carries PAUSED_TEXT, which is how the work is found again.
 */

/** Codes that mean waiting, not retrying soon: a spent usage limit, or no plan or credit. Short rate limits are not pauses. */
const PAUSE_CODES: Record<string, AiPause['kind']> = { CLAUDE_LIMIT: 'limit', CODEX_LIMIT: 'limit', CLAUDE_BILLING: 'billing', API_CREDITS: 'billing' };
const SIGN_IN: Record<string, SignInNeeded> = {
  CLAUDE_AUTH: { provider: 'claude', message: 'Imprint can’t use your Claude account. Your work is saved. Run claude in a terminal and sign in.' },
  CODEX_AUTH: { provider: 'codex', message: 'Imprint can’t use your Codex account. Your work is saved. Run codex login in a terminal and sign in with ChatGPT.' },
  API_AUTH: { provider: 'openai', message: 'OpenAI refused the API key. Your work is saved. Check OPENAI_API_KEY, then restart Imprint.' },
};
export const PAUSED_TEXT = 'Imprint will continue automatically';
export const isPausedFailure = (error: string | undefined) => Boolean(error?.includes(PAUSED_TEXT));
/** How often to look again when the provider did not say when it resets. */
export const PROBE_MS = 30 * 60_000;
/** A lapsed plan rarely comes back within minutes. */
export const BILLING_PROBE_MS = 60 * 60_000;
/** Started work waits a minute past the stated reset, for the provider's clock. */
const RESET_GRACE_MS = 60_000;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const validZone = (zone: string) => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } };
const dayIn = (at: number, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

/**
 * When a usage limit resets, from the provider's own words: "resets 3pm (Africa/Accra)", "resets Dec 18, 3:30pm",
 * "try again at 3:05 PM", "try again in 2 hours 13 minutes". Null when it does not say.
 */
export function parseResetAt(text: string | undefined, now: Date, timeZone: string): Date | null {
  if (!text) return null;
  // An exact time from the provider's own account data.
  const exact = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z\b/.exec(text);
  if (exact && Date.parse(exact[0]) > now.getTime()) return new Date(exact[0]);
  const relative = /(?:try again|resets?)\s+in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m)\b[\s,and]*)+)/i.exec(text);
  if (relative) {
    let ms = 0;
    for (const [, amount, unit] of relative[1].matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m)\b/gi)) {
      const u = unit.toLowerCase();
      ms += Number(amount) * (u.startsWith('d') ? 86_400_000 : u.startsWith('h') ? 3_600_000 : 60_000);
    }
    return ms ? new Date(now.getTime() + ms) : null;
  }
  const clock = /(?:resets?|try again)\s+(?:at\s+|on\s+)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?:\s*\(([^)]+)\))?/i.exec(text);
  if (!clock) return null;
  const [, monthName, dayOfMonth, hourText, minuteText, half, stated] = clock;
  const zone = stated && validZone(stated.trim()) ? stated.trim() : timeZone;
  const hour = (Number(hourText) % 12) + (half.toLowerCase() === 'p' ? 12 : 0);
  const minutes = hour * 60 + Number(minuteText ?? 0);
  if (hour > 23 || Number(minuteText ?? 0) > 59) return null;
  if (monthName) {
    const month = MONTHS.indexOf(monthName.toLowerCase());
    if (month < 0) return null;
    const year = Number(dayIn(now.getTime(), zone).slice(0, 4));
    const day = (y: number) => `${y}-${String(month + 1).padStart(2, '0')}-${String(Number(dayOfMonth)).padStart(2, '0')}`;
    const at = zonedTime(day(year), minutes, zone);
    // "Jan 2" read in late December is next year's.
    return new Date(at >= now.getTime() - 86_400_000 ? at : zonedTime(day(year + 1), minutes, zone));
  }
  const today = dayIn(now.getTime(), zone);
  const at = zonedTime(today, minutes, zone);
  return new Date(at > now.getTime() ? at : zonedTime(addDays(today, 1), minutes, zone));
}

const resetPhrase = (until: string | null, timeZone: string, now: Date) => {
  if (!until) return '';
  const at = new Date(until), sameDay = dayIn(at.getTime(), timeZone) === dayIn(now.getTime(), timeZone);
  const time = new Intl.DateTimeFormat('en', { timeZone, hour: 'numeric', minute: '2-digit', ...(sameDay ? {} : { weekday: 'short' }) }).format(at);
  return ` at ${time}`;
};

/** What the learner reads: what happened, that nothing is lost, and when Imprint carries on. */
export function pauseMessage(pause: Pick<AiPause, 'provider' | 'kind' | 'until'>, timeZone: string, now = new Date()): string {
  const name = pause.provider === 'codex' ? 'Codex' : pause.provider === 'openai' ? 'OpenAI' : 'Claude';
  if (pause.kind === 'billing' && pause.provider === 'openai')
    return `Your OpenAI API credits are used up. Your work is saved. Add credits; ${PAUSED_TEXT} once it works again.`;
  if (pause.kind === 'billing')
    return `Your ${name} account has no active plan or credit. Your work is saved. Renew the plan or add credit; ${PAUSED_TEXT} once it works again.`;
  return `Your ${name} usage limit is reached. Your work is saved, and ${PAUSED_TEXT} when it resets${resetPhrase(pause.until, timeZone, now)}.`;
}

export interface AiPauseOptions {
  now?: () => Date;
  timeZone: () => string;
  /** The selected provider, when an error does not say which it came from. */
  provider: () => string;
  /** A tiny request that only succeeds when the limit has reset. */
  probe: () => Promise<void>;
  /** Retries the work that failed while paused; returns how much was restarted. */
  resume: () => Promise<number>;
  onChange?: (pause: AiPause | null, resumed?: { count: number; pause: AiPause }) => void;
}

export class AiPauseService {
  private pause: AiPause | null = null;
  private signIn: SignInNeeded | null = null;
  private lastResumed: { at: string; count: number; pauseId: string } | null = null;
  private timer?: NodeJS.Timeout;
  private probing = false;
  private stopped = false;
  private readonly now: () => Date;

  constructor(private readonly options: AiPauseOptions) {
    this.now = options.now ?? (() => new Date());
  }

  current(): AiPause | null { return this.pause; }
  resumed() { return this.lastResumed; }
  view(): AiPauseView { return { pause: this.pause, signIn: this.signIn, resumed: this.lastResumed }; }
  stop() { this.stopped = true; clearTimeout(this.timer); }

  /** Records a pause from a provider failure; returns the failure to throw in its place, which carries the learner's message. */
  observe(error: unknown): unknown {
    if (!(error instanceof LearningProviderError)) return error;
    if (SIGN_IN[error.code]) this.signIn = SIGN_IN[error.code];
    if (!PAUSE_CODES[error.code]) return error;
    // A spent plan answers only an account that is signed in.
    this.signIn = null;
    const now = this.now(), zone = this.options.timeZone(), kind = PAUSE_CODES[error.code];
    const provider = error.code.startsWith('CLAUDE_') ? 'claude' : error.code.startsWith('CODEX_') ? 'codex' : error.code.startsWith('API_') ? 'openai' : this.options.provider();
    const until = kind === 'limit' ? parseResetAt(error.detail, now, zone) : null;
    if (!this.pause) {
      this.pause = { id: randomUUID(), provider, kind, since: now.toISOString(), until: until?.toISOString() ?? null, message: '' };
      this.pause.message = pauseMessage(this.pause, zone, now);
      this.options.onChange?.(this.pause);
    } else if (until && (!this.pause.until || until.getTime() > Date.parse(this.pause.until))) {
      this.pause = { ...this.pause, until: until.toISOString() };
      this.pause.message = pauseMessage(this.pause, zone, now);
      this.options.onChange?.(this.pause);
    }
    this.schedule();
    return new LearningProviderError(error.code, this.pause.message, error.detail);
  }

  /**
   * Until a stated reset time, new work fails at once with the same message and is picked up again on resume.
   * Without one (a lapsed plan, or a limit that gave no time) calls still go through: they fail fast and free, and the first
   * that succeeds, such as the learner's own retry after renewing, ends the pause.
   */
  check() {
    if (!this.pause?.until || Date.parse(this.pause.until) <= this.now().getTime()) return;
    throw new LearningProviderError('AI_PAUSED', this.pause.message);
  }

  /** Wraps any AI call: held while paused, and a limit failure starts a pause. */
  call<A extends unknown[], R>(fn: (...args: A) => Promise<R>, self?: unknown): (...args: A) => Promise<R> {
    return async (...args: A): Promise<R> => {
      this.check();
      let result: R;
      try { result = await fn.apply(self, args); } catch (error) { throw this.observe(error); }
      this.signIn = null;
      if (this.pause && !this.probing) void this.end(this.pause);
      return result;
    };
  }

  /** Wraps a provider so every call is held while paused and every limit failure starts a pause. */
  guard(provider: LearningAgentProvider): LearningAgentProvider {
    const wrap = <A extends unknown[], R>(call: ((...args: A) => Promise<R>) | undefined) => call && this.call(call, provider);
    return new Proxy(provider, {
      get: (target, key, receiver) => {
        const value = Reflect.get(target, key, receiver);
        if (key === 'run' || key === 'generate' || key === 'compact') return wrap(value as (...args: unknown[]) => Promise<unknown>);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  private schedule() {
    clearTimeout(this.timer);
    if (!this.pause || this.stopped) return;
    const wait = this.pause.until
      ? Math.max(Date.parse(this.pause.until) + RESET_GRACE_MS - this.now().getTime(), 0)
      : this.pause.kind === 'billing' ? BILLING_PROBE_MS : PROBE_MS;
    this.timer = setTimeout(() => void this.tryResume(), Math.min(wait, 2 ** 31 - 1));
    this.timer.unref?.();
  }

  /** The learner's "Check again": whichever of the two is in the way. */
  async recheck() {
    if (this.pause) return void await this.tryResume();
    if (!this.signIn || this.probing || this.stopped) return;
    this.probing = true;
    try { await this.options.probe(); this.signIn = null; }
    catch (error) { this.observe(error); }
    finally { this.probing = false; }
  }

  /** Probes once; on success the pause ends and saved work is retried. A failing probe keeps the pause and tries later. */
  async tryResume(): Promise<boolean> {
    const pause = this.pause;
    if (!pause || this.probing || this.stopped) return false;
    this.probing = true;
    try {
      await this.options.probe();
    } catch (error) {
      this.probing = false;
      this.observe(error);
      // Still limited with no later reset time given, or failing some other way: look again in a while.
      if (this.pause?.until && Date.parse(this.pause.until) <= this.now().getTime()) this.pause = { ...this.pause, until: null };
      this.schedule();
      return false;
    }
    this.probing = false;
    await this.end(pause);
    return true;
  }

  /** The plan works again: the pause ends and the saved work restarts. */
  private async end(pause: AiPause) {
    if (this.pause?.id !== pause.id) return;
    this.pause = null;
    clearTimeout(this.timer);
    const count = await this.options.resume().catch(() => 0);
    this.lastResumed = { at: this.now().toISOString(), count, pauseId: pause.id };
    this.options.onChange?.(null, { count, pause });
  }
}
