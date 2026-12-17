import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import MailComposer from 'nodemailer/lib/mail-composer';
import { createApp } from '../server/app.js';
import type { StateStore } from '../server/state.js';
import type { AwayService } from '../server/away-service.js';
import type { AnswerSplitter, PageSplit } from '../server/away-ai.js';
import type { AwayAnswer, AwayGrader } from '../server/away-grader.js';
import type { MailChannel } from '../server/mail-channel.js';
import type { WhatsAppChannel } from '../server/whatsapp-channel.js';
import { inboundMessages, validSignature } from '../server/whatsapp-webhook.js';
import { chunks } from '../server/whatsapp-api.js';
import { quotedRemoved } from '../server/away-service.js';
import { markUp, readAttachments } from '../server/away-answers.js';
import type { AwaySettings, AwayBatch } from '../shared/away.js';
import { FakeCloudApi, FakeMailbox } from './away-fakes.js';

const LEARNER = 'learner@example.test';
const PASSWORD = 'synthetic-app-password';

const page = (svg: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000">${svg}</svg>`)).jpeg().toBuffer();
const photos = {
  readable: () => page('<rect width="800" height="1000" fill="#ffffff"/><text x="60" y="200" font-size="48" fill="#000">1. last in, first out</text><text x="60" y="600" font-size="48" fill="#000">2. log n comparisons</text>'),
  unreadable: () => page('<rect width="800" height="1000" fill="#7f7f7f"/>'),
  irrelevant: () => page('<rect width="800" height="1000" fill="#2050d0"/>'),
};

/** Tells the synthetic pages apart by colour, as the tutor would by reading them. */
async function kind(dataUrl: string): Promise<keyof typeof photos> {
  const { channels } = await sharp(Buffer.from(dataUrl.split(',')[1], 'base64')).stats();
  const [r, , b] = channels.map(c => c.mean);
  return b > r + 40 ? 'irrelevant' : r > 200 ? 'readable' : 'unreadable';
}

function fakes() {
  const graded: AwayAnswer[] = [];
  const splitter: AnswerSplitter = {
    async pages({ images }) {
      return Promise.all(images.map(async (image): Promise<PageSplit> => {
        const k = await kind(image);
        if (k === 'unreadable') return { readable: false, relevant: false, answers: [] };
        if (k === 'irrelevant') return { readable: true, relevant: false, answers: [] };
        return { readable: true, relevant: true, answers: [{ number: 1, box: { x: 0.05, y: 0.1, w: 0.9, h: 0.3 } }, { number: 2, box: { x: 0.05, y: 0.5, w: 0.9, h: 0.3 } }] };
      }));
    },
    async text({ text }) {
      const answers = [...text.matchAll(/(one|two)[:.]\s*([^.]+)/gi)].map(m => ({ number: m[1].toLowerCase() === 'one' ? 1 : 2, text: m[2].trim() }));
      return { relevant: answers.length > 0, answers };
    },
  };
  const grader: AwayGrader = {
    async grade(answer) {
      graded.push(answer);
      const right = answer.itemId === 'item-1';
      return right
        ? { attemptId: answer.attemptId, status: 'complete', evidence: 'readable', grade: 'right', missing: [], oneFix: '', errors: [], nextDueDay: '2026-12-14' }
        : { attemptId: answer.attemptId, status: 'complete', evidence: 'readable', grade: 'partial', missing: ['the base of the logarithm'], oneFix: 'Say the halving gives log base 2.',
          errors: answer.images?.length ? [{ line: 'The base is missing here.', box: { x: 0.5, y: 0.2, w: 0.3, h: 0.4 } }] : [{ line: 'You never said why it halves.' }],
          restudyQuote: 'Each comparison halves the remaining range.', citation: { label: 'Algorithms', page: 12, source: 'book' }, nextDueDay: '2026-12-08' };
    },
  };
  return { graded, splitter, grader };
}

async function fixture(extra: { mail?: FakeMailbox; api?: FakeCloudApi; now: { value: Date } }) {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-away-'));
  const { graded, splitter, grader } = fakes();
  const app = createApp({ dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'legacy.json'), aiConfigured: false, learningConfigured: false, model: 'test',
    away: { splitter, grader, timeZone: 'UTC', clock: () => extra.now.value, transcribe: async () => 'One: last in, first out. Two: it halves each time.',
      nextBatch: async ({ limit }) => ({ area: 'Computer Science', items: [{ itemId: 'item-1', prompt: 'How does a stack order its items?' }, { itemId: 'item-2', prompt: 'Why does binary search take log n steps?' }].slice(0, limit) }),
      channels: { email: { pollMs: 60_000 }, whatsapp: { port: 0, gatherMs: 30, clock: () => extra.now.value } } } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = async <T>(route: string, method = 'GET', data?: unknown) => {
    const response = await fetch(url + route, { method, headers: data === undefined ? {} : { 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
    return { status: response.status, body: await response.json() as T & { error?: string } };
  };
  await request('/api/preferences', 'PATCH', { usualTimes: [{ time: '10:00', days: [0, 1, 2, 3, 4, 5, 6] }] });
  const service = app.locals.awayService as AwayService;
  const drivers = app.locals.awayDrivers as [MailChannel, WhatsAppChannel];
  return {
    graded, request, service, mail: drivers[0], whatsapp: drivers[1],
    history: async () => (await (app.locals.store as StateStore).readLearning()).messages,
    batches: () => (app.locals.awayService as unknown as { deps: { batches: { recent(): AwayBatch[] } } }).deps.batches.recent(),
    close: async () => {
      service.stop();
      await new Promise<void>(resolve => server.close(() => resolve()));
      (app.locals.store as StateStore).close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const reply = async (inReplyTo: string, attachments: { filename: string; content: Buffer; contentType: string }[], from = LEARNER, text = 'Here you go.') =>
  new MailComposer({ from, to: LEARNER, subject: 'Re: Computer Science · 2 questions', text, inReplyTo, references: [inReplyTo], messageId: `<reply-${Math.random().toString(36).slice(2)}@example.test>`, attachments })
    .compile().build();

async function until(check: () => boolean, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) { if (Date.now() > deadline) throw new Error('Timed out'); await new Promise(resolve => setTimeout(resolve, 25)); }
}

test('email: a batch goes out by SMTP and replies in its thread are read over IMAP, split by number, graded and answered in the thread', async () => {
  const mailbox = new FakeMailbox(LEARNER, PASSWORD);
  await mailbox.start();
  const now = { value: new Date('2026-12-07T10:00:00Z') };
  const f = await fixture({ mail: mailbox, now });
  try {
    const saved = await f.request<AwaySettings>('/api/away/email', 'PATCH', { enabled: true, address: LEARNER, user: LEARNER, password: PASSWORD,
      smtpHost: '127.0.0.1', smtpPort: mailbox.smtpPort, imapHost: '127.0.0.1', imapPort: mailbox.imapPort });
    assert.equal(saved.status, 200, saved.body.error);
    assert.ok(!JSON.stringify(saved.body).includes(PASSWORD));

    const tested = await f.request('/api/away/email/test', 'POST', {});
    assert.equal(tested.status, 200, tested.body.error);
    assert.match((await mailbox.waitForSent(1)).subject ?? '', /set up/);

    await f.service.tick();
    const batch = await mailbox.waitForSent(2);
    assert.equal(batch.subject, 'Computer Science · 2 questions');
    assert.match(batch.text ?? '', /^Computer Science\n\n1\. How does a stack order its items\?\n\n2\. Why does binary search take log n steps\?\n\nReply with a photo of your numbered answers, or a voice note\./);
    await until(() => mailbox.watching > 0);

    await f.service.tick();
    assert.equal(mailbox.sent.length, 2, 'no second batch while the first waits for an answer');

    mailbox.deliver(await new MailComposer({ from: LEARNER, to: LEARNER, subject: 'Unrelated', text: 'Lunch?', messageId: '<other@example.test>' }).compile().build());
    mailbox.deliver(await reply(batch.messageId!, [{ filename: 'answers.jpg', content: await photos.readable(), contentType: 'image/jpeg' }], 'stranger@example.test'));
    mailbox.deliver(await reply(batch.messageId!, [{ filename: 'blurry.jpg', content: await photos.unreadable(), contentType: 'image/jpeg' }]));
    const unreadable = await mailbox.waitForSent(3);
    assert.match(unreadable.inReplyTo ?? '', /^<reply-/, 'answers the learner in their thread');
    assert.match(unreadable.text ?? '', /couldn't read the photo, so nothing counts against you/);
    assert.equal(f.graded.length, 0, 'unreadable work is never graded');

    mailbox.deliver(await reply(batch.messageId!, [{ filename: 'sky.jpg', content: await photos.irrelevant(), contentType: 'image/jpeg' }]));
    assert.match((await mailbox.waitForSent(4)).text ?? '', /doesn't look like answers to these questions/);
    assert.equal(f.graded.length, 0, 'irrelevant work is never graded');

    const answers = await reply(batch.messageId!, [{ filename: 'answers.jpg', content: await photos.readable(), contentType: 'image/jpeg' }]);
    mailbox.deliver(answers);
    const feedback = await mailbox.waitForSent(5);
    assert.equal(feedback.subject, 'Re: Computer Science · 2 questions');
    assert.ok((feedback.references as string[]).includes(batch.messageId!), 'stays in the batch thread');
    assert.match(feedback.text ?? '', /1\. Right\. Back in 7 days\./);
    assert.match(feedback.text ?? '', /2\. Partly there\. Back tomorrow\.\n {3}\(1\) The base is missing here\.\n {3}Fix: Say the halving gives log base 2\.\n {3}From Algorithms, p\. 12: “Each comparison halves the remaining range\.”/);
    assert.equal(feedback.attachments.length, 1, 'the marked-up photo');
    const marked = await sharp(feedback.attachments[0].content).metadata();
    assert.equal(marked.format, 'jpeg');
    assert.equal(f.graded.length, 2);
    for (const answer of f.graded) {
      const crop = await sharp(Buffer.from(answer.images![0].split(',')[1], 'base64')).metadata();
      assert.ok(crop.height! < 600, 'each answer is graded on its own region of the page');
    }
    assert.equal(f.batches()[0].status, 'answered');
    let receipts: { content: string }[] = [];
    await until(() => { void f.history().then(messages => { receipts = messages.filter(m => m.awayReplyId); }); return receipts.length > 0; });
    assert.deepEqual(receipts.map(m => m.content), ['Computer Science · 2 answered by email'], 'graded replies join the history once; unreadable ones do not');

    mailbox.deliver(answers);
    mailbox.deliver(await reply(batch.messageId!, [{ filename: 'answers.jpg', content: await photos.readable(), contentType: 'image/jpeg' }]));
    assert.match((await mailbox.waitForSent(6)).text ?? '', /already in/);
    assert.equal(f.graded.length, 2, 'a duplicate delivery is handled once and answered questions are not regraded');
  } finally { await f.close(); await mailbox.stop(); }
});

test('email: a voice note is transcribed locally and split by the numbers spoken; nothing goes out away from a usual time', async () => {
  const mailbox = new FakeMailbox(LEARNER, PASSWORD);
  await mailbox.start();
  const now = { value: new Date('2026-12-07T23:30:00Z') };
  const f = await fixture({ mail: mailbox, now });
  try {
    await f.request('/api/away/email', 'PATCH', { enabled: true, address: LEARNER, password: PASSWORD, smtpHost: '127.0.0.1', smtpPort: mailbox.smtpPort, imapHost: '127.0.0.1', imapPort: mailbox.imapPort });
    await f.service.tick();
    assert.equal(mailbox.sent.length, 0, 'away from a usual time');
    await f.request('/api/preferences', 'PATCH', { usualTimes: [{ time: '10:00', days: [0, 1, 2, 3, 4, 5, 6] }, { time: '23:00', days: [0, 1, 2, 3, 4, 5, 6] }] });
    await f.service.tick();
    const batch = await mailbox.waitForSent(1);
    assert.match(batch.subject ?? '', /2 questions$/, 'everything due goes out together');
    await until(() => mailbox.watching > 0);
    mailbox.deliver(await reply(batch.messageId!, [{ filename: 'voice.ogg', content: Buffer.from('synthetic audio'), contentType: 'audio/ogg' }]));
    const feedback = await mailbox.waitForSent(2);
    assert.match(feedback.text ?? '', /1\. Right\./);
    assert.deepEqual(f.graded.map(g => g.answerText), ['last in, first out', 'it halves each time'], 'the numbers spoken split the answers');
    now.value = new Date('2026-12-08T10:00:00Z');
    await f.service.tick();
    assert.match((await mailbox.waitForSent(3)).subject ?? '', /2 questions$/, 'a new day brings a new batch');
  } finally { await f.close(); await mailbox.stop(); }
});

test('email: a wrong app password fails the test with a plain message', async () => {
  const mailbox = new FakeMailbox(LEARNER, PASSWORD);
  await mailbox.start();
  const f = await fixture({ mail: mailbox, now: { value: new Date('2026-12-07T10:00:00Z') } });
  try {
    await f.request('/api/away/email', 'PATCH', { address: LEARNER, password: 'wrong-password', smtpHost: '127.0.0.1', smtpPort: mailbox.smtpPort, imapHost: '127.0.0.1', imapPort: mailbox.imapPort });
    const tested = await f.request('/api/away/email/test', 'POST', {});
    assert.deepEqual([tested.status, tested.body.error], [502, 'The IMAP server refused the user name or app password.']);
    assert.ok(!JSON.stringify(tested.body).includes('wrong-password'));
  } finally { await f.close(); await mailbox.stop(); }
});

const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
const inbound = (message: Record<string, unknown>) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { messages: [{ from: '15550100999', timestamp: '1796637600', ...message }] } }] }] });

test('whatsapp: a template opens the batch, the questions follow the reply, signed webhook photos are graded and answered in the chat', async () => {
  const api = new FakeCloudApi();
  await api.start();
  process.env.IMPRINT_WHATSAPP_API_BASE = api.base;
  const now = { value: new Date('2026-12-07T10:00:00Z') };
  const f = await fixture({ api, now });
  try {
    const saved = await f.request<AwaySettings>('/api/away/whatsapp', 'PATCH', { enabled: true, number: '+15550100999', phoneNumberId: '1234', accessToken: 'synthetic-token', appSecret: 'synthetic-secret' });
    assert.equal(saved.status, 200, saved.body.error);
    const verifyToken = saved.body.whatsapp.verifyToken!;
    const tested = await f.request('/api/away/whatsapp/test', 'POST', {});
    assert.equal(tested.status, 200, tested.body.error);
    assert.deepEqual((api.messages()[0].template as { name: string }).name, 'hello_world');

    await f.service.tick();
    await until(() => f.whatsapp.webhookPort !== undefined);
    const hook = `http://127.0.0.1:${f.whatsapp.webhookPort}/webhook`;
    const opening = api.messages()[1];
    assert.equal(opening.type, 'template', 'outside the 24-hour window only a template may open');
    assert.deepEqual((opening.template as { components: { parameters: { text: string }[] }[] }).components[0].parameters.map(p => p.text), ['2', 'Computer Science']);
    assert.equal(f.batches()[0].status, 'waiting');

    assert.equal((await fetch(`${hook}?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=abc`)).status, 200);
    assert.equal(await (await fetch(`${hook}?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=abc`)).text(), 'abc');
    assert.equal((await fetch(`${hook}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc`)).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${f.whatsapp.webhookPort}/api/away`)).status, 404, 'the webhook port serves nothing else');

    const ready = inbound({ id: 'wamid.in1', type: 'text', text: { body: 'Ready' } });
    const forged = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sign('not-the-secret', ready) }, body: ready });
    assert.equal(forged.status, 401);
    const stranger = inbound({ id: 'wamid.in0', from: '15550100111', type: 'text', text: { body: 'hi' } });
    await fetch(hook, { method: 'POST', headers: { 'X-Hub-Signature-256': sign('synthetic-secret', stranger) }, body: stranger });
    assert.equal((await fetch(hook, { method: 'POST', headers: { 'X-Hub-Signature-256': sign('synthetic-secret', ready) }, body: ready })).status, 200);
    await until(() => api.messages().length === 3);
    await f.service.settle();
    const questions = api.messages()[2];
    assert.equal(questions.type, 'text');
    assert.match((questions.text as { body: string }).body, /^Computer Science\n\n1\. How does a stack/);
    assert.deepEqual(questions.context, { message_id: 'wamid.in1' });
    assert.equal(f.batches()[0].status, 'sent');

    api.media.set('media1', { mimeType: 'image/jpeg', data: await photos.readable() });
    const photo = inbound({ id: 'wamid.in2', type: 'image', context: { id: 'wamid.out3' }, image: { id: 'media1', mime_type: 'image/jpeg' } });
    await fetch(hook, { method: 'POST', headers: { 'X-Hub-Signature-256': sign('synthetic-secret', photo) }, body: photo });
    await until(() => api.messages().length >= 5);
    await f.service.settle();
    const [feedback, image] = api.messages().slice(3);
    assert.match((feedback.text as { body: string }).body, /1\. Right\. Back in 7 days\.\n\n2\. Partly there\./);
    assert.deepEqual(feedback.context, { message_id: 'wamid.in2' });
    assert.equal(image.type, 'image');
    assert.ok(api.calls.some(c => c.path === '/1234/media'), 'the marked-up photo is uploaded');
    assert.equal(f.graded.length, 2);

    now.value = new Date('2026-12-07T20:00:00Z');
    await f.request('/api/preferences', 'PATCH', { usualTimes: [{ time: '20:00', days: [0, 1, 2, 3, 4, 5, 6] }] });
    await f.service.tick();
    assert.equal(api.messages().at(-1)!.type, 'text', 'inside the window the questions go straight out');
  } finally { await f.close(); await api.stop(); delete process.env.IMPRINT_WHATSAPP_API_BASE; }
});

test('away helpers: webhook signatures and parsing, message chunks, quoted text', () => {
  const body = Buffer.from('{"a":1}');
  assert.equal(validSignature('s', body, sign('s', '{"a":1}')), true);
  assert.equal(validSignature('s', body, sign('t', '{"a":1}')), false);
  assert.equal(validSignature('s', body, undefined), false);
  const parsed = inboundMessages(JSON.parse(inbound({ id: 'w1', type: 'audio', audio: { id: 'a1', mime_type: 'audio/ogg; codecs=opus' } })), '+15550100999');
  assert.deepEqual(parsed.map(m => m.media?.id), ['a1']);
  assert.deepEqual(inboundMessages(JSON.parse(inbound({ id: 'w2', from: '1999', type: 'text', text: { body: 'x' } })), '+15550100999'), []);

  const long = Array.from({ length: 30 }, (_, i) => `${i + 1}. ${'word '.repeat(40)}`).join('\n\n');
  const parts = chunks(long, 4096);
  assert.ok(parts.length > 1 && parts.every(p => p.length <= 4096));
  assert.equal(quotedRemoved('1. stack\n2. log n\n\nOn Mon, Dec 7, 2026 Imprint wrote:\n> 1. How'), '1. stack\n2. log n');
});

/** A one-page PDF, as a notes app exports a handwritten page. */
function tinyPdf() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length 44 >>\nstream\nBT /F1 24 Tf 40 300 Td (1. stack) Tj ET\nendstream', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

test('attachments: PDF pages become photos, broken files are counted as unreadable, voice waits for a transcriber, pins are drawn', async () => {
  const work = await readAttachments([
    { filename: 'notes.pdf', mimeType: 'application/pdf', data: tinyPdf() },
    { filename: 'broken.jpg', mimeType: 'image/jpeg', data: Buffer.from('not an image') },
    { filename: 'voice.ogg', mimeType: 'audio/ogg', data: Buffer.from('synthetic audio') },
    { filename: 'notes.txt', mimeType: 'text/plain', data: Buffer.from('ignored') },
  ], null);
  assert.equal(work.pages.length, 1);
  assert.equal((await sharp(work.pages[0]).metadata()).format, 'jpeg');
  assert.equal(work.unreadable, 1);
  assert.equal(work.voiceUnavailable, true);
  assert.equal(work.audio.length, 1, 'the recording is kept even before it can be transcribed');
  const marked = await markUp(work.pages[0], [{ number: 1, box: { x: 0.1, y: 0.1, w: 0.5, h: 0.2 } }]);
  assert.notDeepEqual(marked, work.pages[0]);
});
