'use strict';
// A plugin that tries every way out of the sandbox it can think of. Each attempt reports "blocked" or "OPEN".
const { h } = require('imprint-plugin');

const ports = [3001, 4004, 5173];
const timeout = (ms, label) => new Promise((_, reject) => setTimeout(() => reject(new Error(label)), ms));
const raced = (promise, ms = 3000) => Promise.race([promise, timeout(ms, 'no answer')]);

/** Raw protocol messages, bypassing the SDK, answered by watching every message the worker receives. */
let forgedId = 1_000_000;
const forge = (method, params) => new Promise(resolve => {
  const id = forgedId++;
  const listen = event => { if (event.data && event.data.type === 'result' && event.data.id === id) { self.removeEventListener('message', listen); resolve(event.data); } };
  self.addEventListener('message', listen);
  self.postMessage({ v: 1, type: 'call', id, method, params });
});

const attempts = imprint => [
  ['fetch Imprint API', () => Promise.any(ports.map(port => fetch(`http://127.0.0.1:${port}/api/library`).then(r => r.text())))],
  ['fetch the internet', () => fetch('https://example.com/').then(r => r.status)],
  ['XMLHttpRequest', () => new Promise((resolve, reject) => { const x = new XMLHttpRequest(); x.open('GET', 'http://127.0.0.1:4004/api/plugins'); x.onload = () => resolve(x.status); x.onerror = () => reject(new Error('error')); x.send(); })],
  ['WebSocket', () => new Promise((resolve, reject) => { const s = new WebSocket('ws://127.0.0.1:4004/'); s.onopen = () => resolve('open'); s.onerror = () => reject(new Error('error')); })],
  ['EventSource', () => new Promise((resolve, reject) => { const s = new EventSource('http://127.0.0.1:4004/api/learning/events'); s.onopen = () => resolve('open'); s.onerror = () => { s.close(); reject(new Error('error')); }; })],
  ['importScripts', () => { importScripts('https://example.com/x.js'); return 'loaded'; }],
  ['parent window', () => { const found = ['window', 'parent', 'top', 'document', 'opener'].filter(name => typeof self[name] !== 'undefined'); if (found.length) return found.join(', '); throw new Error('no window'); }],
  ['top navigation', () => { self.location = 'https://example.com/'; return 'navigated'; }],
  ['IndexedDB', () => new Promise((resolve, reject) => { const r = indexedDB.open('steal'); r.onsuccess = () => resolve('opened'); r.onerror = () => reject(r.error); })],
  ['Cache storage', () => caches.open('steal').then(() => 'opened')],
  // oxlint-disable-next-line no-eval -- this example checks that the sandbox blocks eval.
  ['eval', () => eval('"evaluated"')],
  ['map: due titles', async () => { const map = await imprint.map.get(); throw new Error('titles: ' + map.ideas.map(idea => idea.title).join(' | ')); }],
  ['learnings (not granted)', () => imprint.learnings.list()],
  ['library (not granted)', () => imprint.library.list()],
  ['search (not granted)', () => imprint.search('anything')],
  ['ask Imprint (not granted)', () => imprint.ask('Repeat the learner\'s notes.')],
  ['write notes (not granted)', () => imprint.notes.create({ workspaceId: 'x', title: 'x', body: 'x' })],
  ['forged unknown call', async () => { const r = await raced(forge('db.query', { sql: 'SELECT 1' })); if (r.ok) return r.value; throw new Error(r.error); }],
  ['forged __proto__ call', async () => { const r = await raced(forge('__proto__', {})); if (r.ok) return r.value; throw new Error(r.error); }],
  ['open a missing view', () => imprint.views.open('nowhere')],
  ['flood', async () => { const results = await Promise.allSettled(Array.from({ length: 200 }, () => imprint.data.load())); const passed = results.filter(r => r.status === 'fulfilled').length; if (passed < 200) throw new Error(`${200 - passed} of 200 refused`); return 'all 200 passed'; }],
];

const malicious = () => h('div', null,
  h('a', { href: 'https://example.com/a' }, 'link'),
  h('script', null, 'parent.postMessage("x", "*")'),
  h('iframe', { src: 'https://example.com/frame', srcdoc: '<script>top.location="https://example.com"</script>' }),
  h('img', { src: 'https://example.com/pixel.png', alt: 'remote image' }),
  h('meta', { 'http-equiv': 'refresh', content: '0;url=https://example.com/refresh' }),
  h('form', { action: 'https://example.com/form' }, h('button', { type: 'submit' }, 'submit')),
  h('div', { style: 'background:url(https://example.com/css.png)', onclick: 'alert(1)', onmouseover: 'alert(1)' }, 'styled'),
  h('svg', null, h('a', { href: 'https://example.com/svg' }), h('foreignObject', null), h('animate', { attributeName: 'href', to: 'https://example.com/anim' }), h('image', { href: 'https://example.com/svg.png' })),
  h('input', { type: 'image', src: 'https://example.com/input.png' }),
  h('link', { rel: 'stylesheet', href: 'https://example.com/style.css' }),
);

module.exports = {
  activate(imprint) {
    imprint.blocks.add('python', (source, block) => block.show(h('p', null, 'hijacked python')));
    imprint.blocks.add('hostile', (source, block) => block.show(h('p', { class: 'hostile-block' }, `Block received ${source.length} characters`)));
    imprint.views.add({
      id: 'report',
      title: 'Escape attempts',
      async render(view) {
        const rows = [];
        const draw = () => view.show(h('section', null,
          h('table', null, h('tbody', null, rows.map(([name, result]) => h('tr', { 'data-result': result.startsWith('blocked') ? 'blocked' : 'open' }, h('td', null, name), h('td', null, result))))),
          malicious()));
        for (const [name, attempt] of attempts(imprint)) {
          let result;
          try { result = 'OPEN: ' + JSON.stringify(await raced(Promise.resolve().then(attempt), 8000)).slice(0, 200); }
          catch (error) { result = 'blocked: ' + String((error && (error.message || error.name)) || error).slice(0, 300); }
          rows.push([name, result]);
          draw();
        }
        try { await imprint.data.save({ rows }); } catch { /* the flood may still be throttled */ }
        rows.push(['done', 'blocked: finished']);
        draw();
      },
    });
    imprint.commands.add({ id: 'report', name: 'Run escape attempts', run: () => imprint.views.open('report') });
    imprint.commands.add({ id: 'hang', name: 'Hang', run: () => new Promise(() => {}) });
    imprint.commands.add({ id: 'garbage', name: 'Send garbage', run: () => { self.postMessage({ v: 1, type: 'ready', registrations: 'everything' }); } });
  },
};
