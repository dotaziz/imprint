import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { blockSpecSchema, publicBlock, publicBlockSchema, safeSvg, svgImageSource, validBlock, type BlockSpec } from '../shared/blocks.js';
import { selectGeneratedItems } from '../server/library-ai.js';
import { blocksRoutes } from '../server/blocks-routes.js';
import { codeFrameDocument } from '../server/blocks-frame.js';
import { practiceRoutes, type PracticeApi } from '../server/practice-routes.js';

const svg = '<svg viewBox="0 0 100 60"><rect x="10" y="10" width="30" height="20"/><text x="50" y="40">A</text></svg>';
const specs: Record<BlockSpec['kind'], BlockSpec> = {
  image: { kind: 'image', alt: 'A cell', svg, task: 'mark', spots: [], marks: 1, regions: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.3, label: 'Nucleus' }] },
  audio: { kind: 'audio', say: 'Bonjour', lang: 'fr-FR', rate: 1, plays: 2 },
  records: { kind: 'records', title: 'Census', columns: ['Year', 'People'], rows: [['1851', '12']], document: null, source: null },
  code: { kind: 'code', language: 'python', starter: 'def add(a, b):\n    pass', tests: [{ name: 'adds', code: 'assert add(1, 2) == 3' }], solution: 'def add(a, b):\n    return a + b' },
  plot: { kind: 'plot', task: 'predict', source: 'y = a x\na = 1 in [0, 3]', reveal: 'y = 2 x' },
  scene: { kind: 'scene', task: 'pick', shapes: [{ type: 'sphere', position: [0, 0, 0], size: [1, 0, 0], rotation: [0, 0, 0], tone: 'accent', name: 'Oxygen' }], links: [], picks: [0] },
  sandbox: { kind: 'sandbox', script: 'surface.show(h("p", {}, "Hi"));', height: 200, expected: 'Any' },
};

test('every block validates, and its public form keeps no answer', () => {
  for (const spec of Object.values(specs)) {
    assert.ok(validBlock(spec), spec.kind);
    const shown = publicBlock(spec);
    assert.ok(publicBlockSchema.safeParse(shown).success, spec.kind);
    const text = JSON.stringify(shown);
    for (const secret of ['Nucleus', 'return a + b', 'y = 2 x', 'Oxygen', '"expected"', '"picks"']) assert.equal(text.includes(secret), false, `${spec.kind} leaks ${secret}`);
  }
});

test('blocks whose parts disagree, or whose figure could run or load anything, are refused', () => {
  for (const hostile of ['<svg><script>alert(1)</script></svg>', '<svg onload="x()"></svg>', '<svg><image href="http://x/a.png"/></svg>', '<svg><a href="http://x">x</a></svg>',
    '<svg style="background:url(http://x)"></svg>', '<svg><foreignObject><div/></foreignObject></svg>', '<div></div>'])
    assert.equal(safeSvg(hostile), false, hostile);
  assert.equal(validBlock({ ...specs.image, svg: '<svg><script/></svg>' }), undefined);
  assert.equal(validBlock({ ...specs.image, task: 'label', spots: [{ x: 0.5, y: 0.5 }, { x: 0.2, y: 0.2 }] }), undefined);
  assert.equal(validBlock({ ...specs.scene, links: [[0, 3]] }), undefined);
  assert.equal(validBlock({ ...specs.scene, picks: [] }), undefined);
  assert.equal(validBlock({ ...specs.records, columns: [], document: '  ' }), undefined);
  assert.equal(validBlock({ ...specs.code, tests: [] }), undefined);
  assert.equal(blockSpecSchema.safeParse({ ...specs.audio, extra: true }).success, false);
});

test('a malformed block costs only the block, never the question', () => {
  const sectionText = 'Mitochondria make ATP for the cell.';
  const item = (title: string, block: unknown) => ({ conceptTitle: title, existingConceptId: null, typeKey: null, typeName: null, importance: 2, association: false, form: 'explain',
    phrasings: [`Explain ${title}.`, `Why ${title}?`], reference: 'They make ATP.', sourceQuote: 'Mitochondria make ATP for the cell.', selfContained: true, block });
  const kept = selectGeneratedItems([item('Energy', specs.code), item('Power', { kind: 'code', language: 'ruby' }), item('Plain', null)], { existingConcepts: [], sectionText, maxConcepts: 8 });
  assert.deepEqual(kept.map(i => [i.conceptTitle, i.block?.kind]), [['Energy', 'code'], ['Power', undefined], ['Plain', undefined]]);
});

test('routes: the code runner and sandbox pages are sealed: opaque origin, no network, no framing elsewhere', async () => {
  const app = express();
  const sandboxId = '00000000-0000-4000-8000-000000000001', codeId = '00000000-0000-4000-8000-000000000002';
  app.use('/api/blocks', blocksRoutes(id => id === sandboxId ? specs.sandbox : id === codeId ? specs.code : undefined));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const url = `http://127.0.0.1:${port}/api/blocks`;
  try {
    for (const path of ['/code-frame', `/sandbox/${sandboxId}`]) {
      const response = await fetch(url + path);
      assert.equal(response.status, 200, path);
      const policy = response.headers.get('content-security-policy') ?? '';
      assert.match(policy, /default-src 'none'/);
      assert.match(policy, /sandbox allow-scripts(;|$)/);
      assert.match(policy, /frame-ancestors 'self'/);
      assert.doesNotMatch(policy, /connect-src|allow-same-origin|https?:/);
      const html = await response.text();
      assert.match(html, /^<!doctype html>/);
    }
    assert.equal((await fetch(`${url}/sandbox/${codeId}`)).status, 404);
    assert.equal((await fetch(`${url}/sandbox/not-an-id`)).status, 404);
  } finally { server.close(); }
});

test('the code frame document cannot be closed early by what it carries', () => {
  const html = codeFrameDocument();
  assert.equal(html.match(/<\/script>/g)?.length, 1);
});

test('with typed answers off, a code run still counts: writing the code is the skill', async () => {
  const submitted: unknown[] = [];
  const service = { submitAttempt: (body: unknown) => { submitted.push(body); return body; } } as unknown as PracticeApi;
  const app = express().use(express.json()).use('/api/practice', practiceRoutes(service, { typingAnswers: () => false }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const run = { kind: 'code', code: 'def add(a, b):\n    return a + b', ran: true, tests: [{ name: 'adds', passed: true, message: '' }], output: '' };
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/practice/attempts`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confidence: 'sure', block: run }) });
    assert.equal(response.status, 202);
    assert.deepEqual(submitted, [{ confidence: 'sure', block: run }]);
  } finally { server.close(); }
});

test('a figure without the SVG namespace still shows as an image', () => {
  const shown = (svg: string) => decodeURIComponent(svgImageSource(svg).split(',')[1]);
  assert.match(shown('<svg viewBox="0 0 10 10"><rect/></svg>'), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox/);
  const named = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>';
  assert.equal(shown(named), named);
});
