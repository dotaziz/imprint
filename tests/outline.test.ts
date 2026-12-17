import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.js';
import type { StateStore } from '../server/state.js';
import { addDays, initialSchedule, localDay } from '../shared/spacing.js';
import type { OutlineNode } from '../shared/canvas.js';
import type { Learning } from '../shared/learnings.js';
import type { PracticeAttempt, PracticeConcept, PracticeItem } from '../shared/practice.js';

const zone = 'UTC';
const today = localDay(new Date().toISOString(), zone);

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-outline-'));
  const app = createApp({ dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'legacy.json'), learningConfigured: false, aiConfigured: false, model: 'test', distPath: join(dir, 'no-dist') });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async <T>(route: string, method = 'GET', body?: unknown, type = 'application/json'): Promise<{ status: number; data: T }> => {
    const response = await fetch(url + route, { method, headers: body === undefined ? {} : { 'Content-Type': type }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: response.status, data: await response.json() as T };
  };
  const store = app.locals.store as StateStore;
  const areaId = randomUUID(), workspaceId = randomUUID(), emptyWorkspaceId = randomUUID();
  await send('/api/library/courses', 'POST', { id: areaId, title: 'Thinking' });
  await send('/api/library/workspaces', 'POST', { id: workspaceId, areaId, title: 'Memory' });
  await send('/api/library/workspaces', 'POST', { id: emptyWorkspaceId, areaId, title: 'Empty' });
  const documentId = randomUUID();
  assert.equal((await send(`/api/library/workspaces/${workspaceId}/documents?id=${documentId}&title=Make%20It%20Stick&filename=notes.txt`, 'POST', 'Notes text', 'text/plain')).status, 202);
  await (app.locals.library as { settle(): Promise<void> }).settle();
  const addLearning = (number: number, title: string, fromPage: number, dueDay: string | null, attempted: boolean) => {
    const learning: Learning = { id: randomUUID(), markId: randomUUID(), documentId, courseId: areaId, workspaceId, number, title, summary: title + ' summary',
      points: [{ id: 'p0', text: title + ' point', quote: 'q', page: fromPage }], fromPage, toPage: fromPage, day: today, status: 'ready', revision: 1, tags: [],
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const concept: PracticeConcept = { id: randomUUID(), courseId: areaId, title: title + ' concept', sourceKind: 'mark', sourceId: learning.markId, documentId, importance: 2, association: false, grasped: false,
      status: 'active', schedule: { ...initialSchedule(today), dueDay: dueDay ?? addDays(today, 3) }, createdAt: new Date().toISOString(), learningId: learning.id };
    const item: PracticeItem = { id: randomUUID(), conceptId: concept.id, form: 'recall', phrasings: ['Why?'], reference: 'r', sourceQuote: 'q', citation: { label: 'p', source: 'book' }, revision: 1 };
    const attempt: PracticeAttempt = { id: randomUUID(), itemId: item.id, conceptId: concept.id, createdAt: new Date().toISOString(), day: today, timeZone: zone, kind: 'markRecall',
      confidence: 'sure', snapshotIds: [], hintUsed: false, durationMs: 1000, requestHash: 'h', status: 'complete', grade: 'right' };
    store.library.update(tx => { tx.putLearning(learning); tx.putConcept(concept); tx.putItem(item); if (attempted) tx.putAttempt(attempt); });
    return learning;
  };
  const close = async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    await rm(dir, { recursive: true, force: true });
  };
  return { send, areaId, workspaceId, emptyWorkspaceId, documentId, addLearning, close };
}

const labels = (nodes: OutlineNode[]): string[] => nodes.flatMap(node => [node.label ?? '', ...labels(node.children)]);

test('the outline labels only what has been asked about and is not due', async () => {
  const fx = await fixture();
  try {
    const asked = fx.addLearning(1, 'Retrieval strengthens memory', 3, null, true);
    const unasked = fx.addLearning(2, 'Spacing beats massing', 9, null, false);
    const due = fx.addLearning(3, 'Interleaving helps discrimination', 6, today, true);

    const { status, data } = await fx.send<OutlineNode[]>(`/api/learnings/outline?timeZone=${zone}`);
    assert.equal(status, 200);
    assert.equal(data.length, 1, 'only areas with learnings appear');
    const [area] = data;
    assert.equal(area.label, 'Thinking');
    assert.deepEqual(area.children.map(node => node.label), ['Memory'], 'empty workspaces are left out');
    const [document] = area.children[0].children;
    assert.equal(document.kind, 'document');
    assert.equal(document.label, 'Make It Stick');
    assert.deepEqual(document.children.map(node => node.id), [asked, due, unasked].map(learning => 'learning:' + learning.id), 'learnings in page order');
    const [shown, dueNode, unaskedNode] = document.children;
    assert.equal(shown.label, 'Retrieval strengthens memory');
    assert.equal(shown.learningId, asked.id);
    assert.equal(shown.page, 3);
    assert.deepEqual(shown.children.map(point => point.label), ['Retrieval strengthens memory point']);
    assert.equal(dueNode.hidden, 'due');
    assert.equal(unaskedNode.hidden, 'unasked');
    for (const node of [dueNode, unaskedNode, ...dueNode.children, ...unaskedNode.children]) {
      assert.equal(node.label, undefined);
      assert.equal(node.learningId, undefined);
      assert.equal(node.page, undefined);
    }
    assert.equal(dueNode.children[0].hidden, 'due');
    const words = JSON.stringify(data);
    for (const hidden of ['Spacing', 'Interleaving']) assert.ok(!words.includes(hidden), `${hidden} is never sent`);
    assert.deepEqual(labels(data).filter(Boolean), ['Thinking', 'Memory', 'Make It Stick', 'Retrieval strengthens memory', 'Retrieval strengthens memory point']);

    const scoped = await fx.send<OutlineNode[]>(`/api/learnings/outline?workspaceId=${fx.workspaceId}&timeZone=${zone}`);
    assert.deepEqual(scoped.data.map(node => node.kind), ['workspace']);
    assert.deepEqual((await fx.send<OutlineNode[]>(`/api/learnings/outline?workspaceId=${fx.emptyWorkspaceId}&timeZone=${zone}`)).data, []);
    assert.equal((await fx.send<OutlineNode[]>(`/api/learnings/outline?courseId=${fx.areaId}&timeZone=${zone}`)).data.length, 1);

    assert.equal((await fx.send(`/api/learnings/outline?workspaceId=${randomUUID()}&timeZone=${zone}`)).status, 404);
    assert.equal((await fx.send(`/api/learnings/outline?courseId=${randomUUID()}&timeZone=${zone}`)).status, 404);
    assert.equal((await fx.send('/api/learnings/outline')).status, 400);
    assert.equal((await fx.send('/api/learnings/outline?timeZone=Nowhere/Else')).status, 400);
  } finally {
    await fx.close();
  }
});

test('the workspace list of learnings follows the same rule when given a time zone', async () => {
  const fx = await fixture();
  try {
    fx.addLearning(1, 'Retrieval strengthens memory', 3, null, true);
    fx.addLearning(2, 'Spacing beats massing', 9, null, false);
    fx.addLearning(3, 'Interleaving helps discrimination', 6, today, true);
    const { data } = await fx.send<Learning[]>(`/api/learnings?workspaceId=${fx.workspaceId}&timeZone=${zone}`);
    assert.deepEqual(data.map(learning => [learning.number, learning.withheld ?? 'shown', learning.title]), [[3, 'due', ''], [2, 'unasked', ''], [1, 'shown', 'Retrieval strengthens memory']]);
    const words = JSON.stringify(data);
    for (const hidden of ['Spacing', 'Interleaving']) assert.ok(!words.includes(hidden), `${hidden} is never sent`);
    assert.equal((await fx.send<Learning[]>(`/api/learnings?workspaceId=${fx.workspaceId}`)).data.length, 3);
  } finally {
    await fx.close();
  }
});
