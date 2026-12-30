import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import express from 'express';
import type { Recording } from '../shared/answers.js';
import { corrected, retime } from '../server/voice-correction.js';
import { voiceRoutes } from '../server/voice-routes.js';
import { VoiceStore } from '../server/voice-store.js';

const segments = [{ start: 0, end: 4, text: 'Two face commit blocks.' }, { start: 6, end: 9, text: 'Then it waits.' }];

test('a correction keeps the times of the words around it', () => {
  assert.deepEqual(retime(segments, 'Two phase commit blocks. Then it waits.', 10), [{ ...segments[0], text: 'Two phase commit blocks.' }, segments[1]]);
  const longer = retime(segments, 'Two phase commit blocks. Then the coordinator waits.', 10);
  assert.deepEqual(longer.map(s => [s.start, s.end, s.text]), [[0, 4, 'Two phase commit blocks.'], [6, 9, 'Then the coordinator waits.']]);
});

test('an entirely new wording, or one for a recording without words, stays inside the recording', () => {
  for (const from of [segments, []]) {
    const result = retime(from, 'Something else was said here. And this too, really.', 10);
    assert.equal(result.map(s => s.text).join(' '), 'Something else was said here. And this too, really.');
    assert.ok(result.every((s, i) => s.start >= (result[i - 1]?.end ?? 0) - 1e-9 && s.end >= s.start && s.end <= 10));
  }
});

test('the first wording is kept, and an answer that is handed in can no longer change', async t => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE practice_attempts (learner_id TEXT, payload TEXT)');
  const store = new VoiceStore(db, 'local'), app = express();
  app.use(express.json());
  app.use('/api/voice', voiceRoutes({} as never, store, {} as never, async () => 'en', id => store.handedIn(id)));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const recording: Recording = { id: crypto.randomUUID(), createdAt: '2027-01-01T00:00:00.000Z', durationMs: 10_000, language: 'en', transcript: 'Two face commit blocks. Then it waits.', segments };
  store.put(recording, Buffer.from('audio'), 'audio/wav');
  const patch = (id: string, transcript: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/voice/recordings/${id}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transcript }) });
  assert.equal((await patch(recording.id, '  ')).status, 400);
  assert.equal((await patch(crypto.randomUUID(), 'x')).status, 404);
  assert.equal((await patch(recording.id, 'Two phase commit blocks. Then it waits.')).status, 200);
  await patch(recording.id, 'Two-phase commit blocks. Then it waits.');
  assert.deepEqual([store.get(recording.id)!.transcript, store.get(recording.id)!.original], ['Two-phase commit blocks. Then it waits.', recording.transcript]);
  assert.equal(corrected(recording, recording.transcript), recording);
  db.prepare('INSERT INTO practice_attempts VALUES (?, ?)').run('local', JSON.stringify({ recordingIds: [recording.id] }));
  assert.equal((await patch(recording.id, 'Three phase commit.')).status, 409);
  assert.equal(store.get(recording.id)!.transcript, 'Two-phase commit blocks. Then it waits.');
});
