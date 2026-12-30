import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AiPauseService, isPausedFailure, parseResetAt, PROBE_MS } from '../server/ai-pause.js';
import { LearningProviderError, type LearningAgentProvider } from '../server/learning-provider.js';

const now = new Date('2026-12-17T10:00:00Z');
const at = (text: string, zone = 'UTC') => parseResetAt(text, now, zone)?.toISOString() ?? null;

test('reset time: read from the provider\'s own words', () => {
  assert.equal(at("You've hit your limit · resets 3pm"), '2026-12-17T15:00:00.000Z');
  assert.equal(at("You've hit your limit · resets 3:30pm (America/New_York)"), '2026-12-17T20:30:00.000Z');
  assert.equal(at("You've hit your limit · resets 9am"), '2026-12-18T09:00:00.000Z');
  assert.equal(at("You've hit your weekly limit · resets Dec 20, 5am"), '2026-12-20T05:00:00.000Z');
  assert.equal(at("You've hit your limit · resets Jan 2, 5am"), '2027-01-02T05:00:00.000Z');
  assert.equal(at('You have hit your usage limit. Try again in 2 hours 13 minutes.'), '2026-12-17T12:13:00.000Z');
  assert.equal(at('Usage limit reached. Try again at 3:05 PM.'), '2026-12-17T15:05:00.000Z');
  assert.equal(at('Try again in 3 days'), '2026-12-20T10:00:00.000Z');
  assert.equal(at('Usage limit reached.'), null);
  assert.equal(at(undefined as unknown as string), null);
});

function harness(options: { reset?: string } = {}) {
  let clock = now, calls = 0, probeFails = true, resumed = 0;
  const events: string[] = [];
  const provider: LearningAgentProvider = {
    model: 'test',
    run: async () => {
      calls++;
      throw new LearningProviderError('CLAUDE_LIMIT', 'Claude usage limit reached. Retry when it resets.', options.reset ?? "You've hit your limit · resets 3pm");
    },
  } as unknown as LearningAgentProvider;
  const pause = new AiPauseService({
    now: () => clock, timeZone: () => 'UTC', provider: () => 'claude',
    probe: async () => { if (probeFails) throw new LearningProviderError('CLAUDE_LIMIT', 'limit', "You've hit your limit · resets 4pm"); },
    resume: async () => { resumed++; return 3; },
    onChange: (p, done) => events.push(p ? `paused:${p.until}` : `resumed:${done?.count}`),
  });
  return { pause, guarded: pause.guard(provider), events, get calls() { return calls; }, get resumed() { return resumed; },
    tick: (ms: number) => { clock = new Date(clock.getTime() + ms); }, probeWorks: () => { probeFails = false; } };
}

test('a spent limit pauses: one alert, a message saying the work continues, and later calls wait without reaching the provider', async () => {
  const h = harness();
  try {
    await assert.rejects(h.guarded.run({} as never), (error: LearningProviderError) => error.code === 'CLAUDE_LIMIT' && isPausedFailure(error.message) && /at 3:00\s?PM/.test(error.message));
    assert.deepEqual(h.events, ['paused:2026-12-17T15:00:00.000Z']);
    await assert.rejects(h.guarded.run({} as never), (error: LearningProviderError) => error.code === 'AI_PAUSED' && isPausedFailure(error.message));
    assert.equal(h.calls, 1, 'held work does not spend another request');
    assert.equal(h.events.length, 1, 'the learner is told once');
  } finally { h.pause.stop(); }
});

test('after the reset a probe decides: still limited keeps waiting; working again restarts the saved work and says so', async () => {
  const h = harness();
  try {
    await assert.rejects(h.guarded.run({} as never));
    h.tick(5 * 3_600_000 + 61_000);
    assert.equal(await h.pause.tryResume(), false);
    assert.equal(h.pause.current()?.until, '2026-12-17T16:00:00.000Z', 'a later reset time moves the wait');
    assert.equal(h.resumed, 0);
    h.probeWorks();
    assert.equal(await h.pause.tryResume(), true);
    assert.equal(h.pause.current(), null);
    assert.equal(h.resumed, 1);
    assert.equal(h.pause.resumed()?.count, 3);
    assert.equal(h.events.at(-1), 'resumed:3');
  } finally { h.pause.stop(); }
});

test('without a stated reset time Imprint looks again every half hour; billing says renew', async () => {
  const h = harness({ reset: 'Usage limit reached.' });
  try {
    await assert.rejects(h.guarded.run({} as never), (error: LearningProviderError) => /when it resets\./.test(error.message));
    assert.equal(h.pause.current()?.until, null);
    // No reset time to wait for: the next call still tries, so a renewed plan works at once.
    await assert.rejects(h.guarded.run({} as never), (error: LearningProviderError) => error.code === 'CLAUDE_LIMIT' && isPausedFailure(error.message));
    assert.equal(h.calls, 2);
    assert.equal(h.events.length, 1, 'still one alert');
    assert.equal(PROBE_MS, 30 * 60_000);
  } finally { h.pause.stop(); }
  const billing = new AiPauseService({ now: () => now, timeZone: () => 'UTC', provider: () => 'claude', probe: async () => undefined, resume: async () => 0 });
  try {
    const error = billing.observe(new LearningProviderError('CLAUDE_BILLING', 'x')) as LearningProviderError;
    assert.match(error.message, /no active plan or credit.*Renew the plan or add credit/);
    assert.ok(isPausedFailure(error.message));
    // A short rate limit is not a pause.
    assert.equal(billing.observe(new LearningProviderError('CLAUDE_RATE_LIMIT', 'busy')) instanceof LearningProviderError && billing.current()?.kind, 'billing');
  } finally { billing.stop(); }
});

test('any call that works while paused ends the pause and restarts the saved work', async () => {
  let failing = true, resumed = 0;
  const provider = { model: 'test', run: async () => { if (failing) throw new LearningProviderError('CLAUDE_BILLING', 'x'); return { text: 'ok' }; } } as unknown as LearningAgentProvider;
  const pause = new AiPauseService({ now: () => now, timeZone: () => 'UTC', provider: () => 'claude', probe: async () => undefined, resume: async () => { resumed++; return 2; } });
  try {
    const guarded = pause.guard(provider);
    await assert.rejects(guarded.run({} as never));
    assert.equal(pause.current()?.kind, 'billing');
    failing = false;
    await guarded.run({} as never);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pause.current(), null);
    assert.equal(resumed, 1);
    assert.equal(pause.resumed()?.count, 2);
  } finally { pause.stop(); }
});

test('reset time: an exact time from account data wins', () => {
  assert.equal(at("You've hit your limit · resets 3pm Resets at 2026-12-17T19:30:00.000Z."), '2026-12-17T19:30:00.000Z');
});

test('a refused sign-in is shown until a check or a call works', async () => {
  let signedOut = true;
  const refuse = async () => { if (signedOut) throw new LearningProviderError('CLAUDE_AUTH', 'x'); return { text: 'ok' }; };
  const pause = new AiPauseService({ now: () => now, timeZone: () => 'UTC', provider: () => 'claude', probe: async () => { await refuse(); }, resume: async () => 0 });
  try {
    await assert.rejects(pause.guard({ model: 'test', run: refuse } as unknown as LearningAgentProvider).run({} as never));
    assert.equal(pause.view().signIn?.provider, 'claude');
    assert.equal(pause.view().pause, null);
    await pause.recheck();
    assert.equal(pause.view().signIn?.provider, 'claude');
    signedOut = false;
    await pause.recheck();
    assert.equal(pause.view().signIn, null);
  } finally { pause.stop(); }
});
