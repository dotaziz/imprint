import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.js';
import type { StateStore } from '../server/state.js';
import { initialSchedule, localDay, addDays } from '../shared/spacing.js';
import type { CanvasNode, CanvasView } from '../shared/canvas.js';
import type { Connection, ConnectionPrompt, Learning } from '../shared/learnings.js';
import type { PracticeConcept } from '../shared/practice.js';

const zone = 'UTC';
const today = localDay(new Date().toISOString(), zone);
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/6Xq0WQAAAAASUVORK5CYII=';

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-canvas-'));
  const learnings: Learning[] = [];
  const app = createApp({ dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'legacy.json'), learningConfigured: false, aiConfigured: false, model: 'test',
    distPath: join(dir, 'no-dist'), learnings: { readLearnings: () => learnings } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async <T>(route: string, method = 'GET', body?: unknown, type = 'application/json'): Promise<{ status: number; data: T }> => {
    const response = await fetch(url + route, { method, headers: body === undefined ? {} : { 'Content-Type': type }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: response.status, data: await response.json() as T };
  };
  const store = app.locals.store as StateStore;
  const areaId = randomUUID(), workspaceId = randomUUID();
  await send('/api/library/courses', 'POST', { id: areaId, title: 'Thinking' });
  await send('/api/library/workspaces', 'POST', { id: workspaceId, areaId, title: 'Memory' });
  const documentId = randomUUID();
  assert.equal((await send(`/api/library/workspaces/${workspaceId}/documents?id=${documentId}&title=Book&filename=notes.txt`, 'POST', 'Book text', 'text/plain')).status, 202);
  await (app.locals.library as { settle(): Promise<void> }).settle();
  const addLearning = (title: string) => {
    const learning: Learning = { id: randomUUID(), markId: randomUUID(), documentId, courseId: areaId, workspaceId, number: learnings.length + 1, title, summary: `${title} summary`,
      points: [{ id: 'p0', text: `${title} point`, quote: title, page: 1 }], fromPage: 1, toPage: 1, day: today, status: 'ready', revision: 1, tags: [],
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    learnings.push(learning);
    return learning;
  };
  const addConcept = (title: string, dueDay: string, learningId?: string) => {
    const concept: PracticeConcept = { id: randomUUID(), courseId: areaId, title, sourceKind: 'mark', sourceId: randomUUID(), documentId, importance: 2, association: false, grasped: false,
      status: 'active', schedule: { ...initialSchedule(today), dueDay }, createdAt: new Date().toISOString(), ...(learningId ? { learningId } : {}) };
    store.library.update(tx => tx.putConcept(concept));
    return concept;
  };
  const close = async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    await rm(dir, { recursive: true, force: true });
  };
  return { send, workspaceId, addLearning, addConcept, close };
}

test('a workspace canvas starts empty, saves with a revision and refuses a stale save', async () => {
  const fx = await fixture();
  try {
    const route = `/api/canvas/${fx.workspaceId}?timeZone=${zone}`;
    const empty = await fx.send<CanvasView>(route);
    assert.equal(empty.status, 200);
    assert.deepEqual({ nodes: empty.data.nodes, groups: empty.data.groups, edges: empty.data.edges, revision: empty.data.revision, links: empty.data.links },
      { nodes: [], groups: [], edges: [], revision: 0, links: [] });
    assert.equal((await fx.send(`/api/canvas/${randomUUID()}`)).status, 404);
    assert.equal((await fx.send('/api/canvas/not-an-id')).status, 400);

    const learning = fx.addLearning('Spacing');
    const photo = await fx.send<{ snapshotId: string }>(`/api/canvas/${fx.workspaceId}/photo`, 'POST', { image: pixel });
    assert.equal(photo.status, 201);
    assert.equal((await fx.send(`/api/canvas/${fx.workspaceId}/photo`, 'POST', { image: 'data:image/png;base64,AAAA' })).status, 400);
    const nodes: CanvasNode[] = [
      { id: 'n1', x: 10, y: 20, ref: { kind: 'learning', id: learning.id }, groupId: 'g1' },
      { id: 'n2', x: 300, y: 20, card: { text: 'Why it fades' } },
      { id: 'n3', x: 300, y: 200, width: 160, height: 120, card: { snapshotId: photo.data.snapshotId } },
    ];
    const body = { revision: 0, nodes, groups: [{ id: 'g1', title: 'Chapter 2', x: 0, y: 0, width: 260, height: 160 }], edges: [{ id: 'e1', from: 'n1', to: 'n2' }] };
    const saved = await fx.send<CanvasView>(route, 'PUT', body);
    assert.equal(saved.status, 200);
    assert.equal(saved.data.revision, 1);
    assert.deepEqual(saved.data.nodes, nodes);
    assert.equal(saved.data.ideas.n1.title, 'Learning 1 · Spacing');
    assert.equal(saved.data.ideas.n2, undefined);
    assert.deepEqual((await fx.send<CanvasView>(route)).data.edges, body.edges);

    const stale = await fx.send<{ canvas: CanvasView }>(route, 'PUT', { ...body, nodes: [], groups: [], edges: [] });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.canvas.revision, 1);
    assert.equal(stale.data.canvas.nodes.length, 3);

    const next = { ...body, revision: 1 };
    assert.equal((await fx.send(route, 'PUT', { ...next, nodes: [...nodes, { id: 'n4', x: 0, y: 0, ref: { kind: 'learning', id: learning.id } }] })).status, 400, 'an idea is placed once');
    assert.equal((await fx.send(route, 'PUT', { ...next, groups: [] })).status, 400, 'a node in a missing group');
    assert.equal((await fx.send(route, 'PUT', { ...next, edges: [{ id: 'e1', from: 'n1', to: 'nope' }] })).status, 400);
    assert.equal((await fx.send(route, 'PUT', { ...next, edges: [{ id: 'e1', from: 'n1', to: 'n2', connectionId: randomUUID() }] })).status, 400, 'a card arrow is plain');
    assert.equal((await fx.send(route, 'PUT', { ...next, nodes: [{ id: 'n5', x: 0, y: 0, card: { snapshotId: randomUUID() } }], groups: [], edges: [] })).status, 400);
    assert.equal((await fx.send(route, 'PUT', { ...next, nodes: [{ id: 'n5', x: 0, y: 0, card: {} }], groups: [], edges: [] })).status, 400);
    assert.equal((await fx.send(route, 'PUT', { ...next, nodes: [{ id: 'n5', x: 0, y: 0 }], groups: [], edges: [] })).status, 400);
    assert.equal((await fx.send<CanvasView>(route)).data.revision, 1);
  } finally { await fx.close(); }
});

test('connections between ideas on the canvas show as links; a due idea shows no title and its link no note', async () => {
  const fx = await fixture();
  try {
    const route = `/api/canvas/${fx.workspaceId}?timeZone=${zone}`;
    const spacing = fx.addLearning('Spacing'), testing = fx.addLearning('Testing');
    fx.addConcept('Spacing', addDays(today, 4), spacing.id);
    const due = fx.addConcept('Interleaving', today);
    const nodes: CanvasNode[] = [
      { id: 'a', x: 0, y: 0, ref: { kind: 'learning', id: spacing.id } },
      { id: 'b', x: 200, y: 0, ref: { kind: 'point', learningId: testing.id, id: 'p0' } },
      { id: 'c', x: 400, y: 0, ref: { kind: 'concept', id: due.id } },
      { id: 'd', x: 600, y: 0, ref: { kind: 'learning', id: randomUUID() } },
    ];
    assert.equal((await fx.send(route, 'PUT', { revision: 0, nodes, groups: [], edges: [] })).status, 200);

    const link = await fx.send<Connection & { prompt: ConnectionPrompt }>('/api/connections', 'POST', { id: randomUUID(), a: nodes[0].ref, b: nodes[1].ref });
    assert.equal(link.status, 201);
    await fx.send(`/api/connections/prompts/${link.data.prompt.id}/answer`, 'POST', { answerText: 'Gaps make testing harder and better.' });
    const hidden = await fx.send<Connection & { prompt: ConnectionPrompt }>('/api/connections', 'POST', { id: randomUUID(), a: nodes[2].ref, b: nodes[0].ref });
    await fx.send(`/api/connections/prompts/${hidden.data.prompt.id}/answer`, 'POST', { answerText: 'Mixing gives it away.' });

    const view = (await fx.send<CanvasView>(route)).data;
    assert.equal(view.ideas.a.title, 'Learning 1 · Spacing');
    assert.equal(view.ideas.b.title, 'Testing point');
    assert.equal(view.ideas.c.title, undefined);
    assert.equal(view.ideas.c.due, true);
    assert.equal(view.ideas.d, undefined, 'a removed idea has no entry');
    assert.deepEqual(view.links, [
      { connectionId: link.data.id, from: 'a', to: 'b', status: 'confirmed', note: 'Gaps make testing harder and better.' },
      { connectionId: hidden.data.id, from: 'c', to: 'a', status: 'confirmed' },
    ]);

    fx.addConcept('Spacing again', today, spacing.id);
    const later = (await fx.send<CanvasView>(route)).data;
    assert.equal(later.ideas.a.title, undefined, 'a learning with a due idea is unlabelled');
    assert.equal(later.links[0].note, undefined);
  } finally { await fx.close(); }
});
