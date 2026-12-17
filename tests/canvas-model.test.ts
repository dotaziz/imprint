import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupFrame, rebase, toDoc, toFlow, plainEdge, linkEdge, type CanvasDoc } from '../src/features/canvas/model.js';

const doc: CanvasDoc = {
  groups: [{ id: 'g', title: 'Chapter 1', x: 100, y: 100, width: 300, height: 200 }],
  nodes: [
    { id: 'a', x: 120, y: 150, ref: { kind: 'learning', id: 'l1' }, groupId: 'g' },
    { id: 'b', x: 500, y: 100, width: 180, card: { text: 'Why it fades' } },
  ],
  edges: [{ id: 'e', from: 'a', to: 'b' }],
};

test('the canvas keeps absolute positions; React Flow sees grouped nodes relative to their group', () => {
  const nodes = toFlow(doc);
  assert.equal(nodes[0].type, 'group');
  assert.deepEqual(nodes[1].position, { x: 20, y: 50 });
  assert.equal(nodes[1].parentId, 'g');
  const edges = [...doc.edges.map(plainEdge), linkEdge({ connectionId: 'c', from: 'a', to: 'b', status: 'confirmed' })];
  assert.deepEqual(toDoc(nodes, edges), doc, 'links are never saved as plain arrows');
  const writing = [...nodes, { id: 'c', type: 'card' as const, position: { x: 0, y: 0 }, data: { card: { text: '  ' }, editing: true } }];
  assert.deepEqual(toDoc(writing, edges), doc, 'a card still being written is not saved');
});

test('a save that lost a race is replayed onto the newer canvas', () => {
  const local: CanvasDoc = {
    groups: doc.groups,
    nodes: [{ ...doc.nodes[0], x: 140 }, { id: 'd', x: 0, y: 0, ref: { kind: 'concept', id: 'k' } }],
    edges: [],
  };
  const server: CanvasDoc = {
    groups: [],
    nodes: [doc.nodes[0], doc.nodes[1], { id: 's', x: 9, y: 9, ref: { kind: 'concept', id: 'k' } }, { id: 't', x: 1, y: 1, card: { text: 'New' } }],
    edges: [...doc.edges, { id: 'f', from: 'b', to: 't' }],
  };
  const merged = rebase(doc, local, server);
  assert.deepEqual(merged.groups, [], 'the group removed elsewhere stays removed');
  assert.deepEqual(merged.nodes.map(node => node.id), ['a', 's', 't'], 'b removed here, t added there, one node per idea');
  assert.equal(merged.nodes[0].x, 140);
  assert.equal(merged.nodes[0].groupId, undefined);
  assert.deepEqual(merged.edges, [], 'arrows to removed cards go');
});

test('a group made from a selection wraps every chosen card, with room for its title', () => {
  assert.equal(groupFrame([]), undefined);
  assert.deepEqual(groupFrame([{ x: 100, y: 200, width: 200, height: 48 }, { x: 350, y: 120, width: 180, height: 64 }]),
    { x: 76, y: 72, width: 478, height: 200 });
});
