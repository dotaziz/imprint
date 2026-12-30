import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodePage, webArticle } from '../server/web-article.js';

const filler = 'Spacing reviews apart makes each one harder and the memory that follows stronger. '.repeat(4);
const page = (body: string, head = '') => `<!doctype html><html><head><title>Site</title>${head}</head><body>${body}</body></html>`;

test('an article keeps its headings, lists, quotes, code and tables and loses the page around it', () => {
  const { title, markdown } = webArticle(page(`<nav>Home About</nav><article><h1>Spacing</h1><p>${filler}</p><h2>1. Why</h2><ul><li>First</li><li>Second <b>bold</b></li></ul>
    <blockquote><p>Quoted</p></blockquote><pre>let a = 1;\nlet b = 2;</pre><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2|3</td></tr></table>
    <div class="share-buttons">Share this</div><script>alert(1)</script></article><footer>Imprint</footer>`, '<meta property="og:title" content="Spacing - Site">'));
  assert.equal(title, 'Spacing');
  assert.match(markdown, /^# Spacing\n\n/);
  for (const part of ['## 1. Why', '- First\n- Second **bold**', '> Quoted', '```\nlet a = 1;\nlet b = 2;\n```', '| A | B |\n| --- | --- |\n| 1 | 2\\|3 |']) assert.ok(markdown.includes(part), part);
  for (const gone of ['Home About', 'Share this', 'alert', 'Imprint']) assert.ok(!markdown.includes(gone), gone);
});

test('formulas keep their TeX, powers stay raised, and footnote numbers go', () => {
  const { markdown } = webArticle(page(`<main><h1>Roots</h1><p>${filler}</p><p>Given <math><msup><mi>x</mi><mn>2</mn></msup></math> and x<sup>2</sup> and
    <math><semantics><mi>y</mi><annotation encoding="application/x-tex">\\sqrt{y}</annotation></semantics></math>.<sup><a href="#n">[3]</a></sup></p></main>`));
  assert.ok(markdown.includes('Given ${x}^{2}$ and x² and $\\sqrt{y}$.'), markdown);
  assert.ok(!markdown.includes('[3]'));
});

test('an older page without article markup is read by where its text is, with double breaks as paragraphs', () => {
  const { markdown } = webArticle(page(`<table><tr><td><a href="/">menu</a></td><td><font>October<br><br>${filler}<br><br>${filler}</font></td></tr></table>`));
  assert.ok(markdown.includes('October\n\nSpacing'), markdown);
});

test('a page without an article is refused in plain words', () => {
  assert.throws(() => webArticle(page('<h1>Sign in</h1><form>Email</form>')), /no article to read/);
});

test('the declared encoding is used', () => {
  assert.equal(decodePage(Buffer.from([0x63, 0x61, 0x66, 0xe9]), 'text/html; charset=windows-1252'), 'café');
  assert.equal(decodePage(Buffer.from('café'), 'text/html'), 'café');
});
