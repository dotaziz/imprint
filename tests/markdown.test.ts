import test from 'node:test';
import assert from 'node:assert/strict';
import { inlineMarkdown, markdownSegments, normalizeMathDelimiters, workspaceDocumentPath } from '../src/markdown';

// DOMPurify needs a DOM, which Node lacks; the renderer already escapes raw HTML, so tests check its output directly.
function segments(source: string, workspaceLinks = true) {
  return markdownSegments(source, { workspaceLinks, ownsLanguage: () => false, sanitize: html => html });
}

function render(source: string, workspaceLinks = true) {
  const html = segments(source, workspaceLinks).map(segment => segment.kind === 'html' ? segment.html : '').join('');
  assert.doesNotMatch(html, /katex-error/);
  return html;
}

function mathCount(html: string) {
  return (html.match(/class="katex"/g) ?? []).length;
}

test('workspace references accept only core documents and scoped Markdown paths', () => {
  for (const path of ['USER.md', 'TUTOR.md', 'memories/photography/field-notes.md', 'memories/2026-10-18.md']) assert.equal(workspaceDocumentPath(path), path);
  assert.equal(workspaceDocumentPath('./memories/subject/lesson.md'), 'memories/subject/lesson.md');
  for (const path of [undefined, '', '/USER.md', '../USER.md', 'memories/../USER.md', 'memories/.hidden.md', 'memories/folder./note.md', 'memories/note.txt', 'memories/note.md?extra=1', 'memories/note.md#anchor', 'memories/%2e%2e/USER.md', 'memories\\note.md', 'file:///USER.md', 'https://example.com/memories/note.md', '//example.com/USER.md', 'memories/' + 'a'.repeat(500) + '.md']) assert.equal(workspaceDocumentPath(path), null, String(path));
});

test('saved-note references render accessible dialog controls while web links remain anchors', () => {
  const html = render('[saved note](memories/photography/field-notes.md) and [website](https://example.com/notes)');
  assert.match(html, /<button[^>]+class="[^"]*workspace-document-link/);
  assert.match(html, /aria-haspopup="dialog"/);
  assert.doesNotMatch(html, /href="memories\//);
  assert.match(html, /<a href="https:\/\/example.com\/notes" target="_blank" rel="noopener noreferrer">website<\/a>/);
  // Rendering a note does not recursively create note dialogs or dead local links.
  const readOnly = render('[another note](USER.md) and [web](https://example.com)', false);
  assert.match(readOnly, /<span title="USER.md">another note<\/span>/);
  assert.doesNotMatch(readOnly, /workspace-document-link|href="USER.md"/);
  assert.match(readOnly, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer">web<\/a>/);
});

test('web links open safely without changing email, fragment, or application navigation', () => {
  const html = render('[http](http://example.com) [relative web](//example.com/page) [email](mailto:imprint@example.com) [section](#example) [app](/settings)');
  assert.match(html, /href="http:\/\/example.com" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /href="\/\/example.com\/page" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /<a href="mailto:imprint@example.com">email<\/a>/);
  assert.match(html, /<a href="#example">section<\/a>/);
  assert.match(html, /<a href="\/settings">app<\/a>/);
});

test('standard LaTeX inline and same-line display delimiters render through KaTeX', () => {
  const html = render(String.raw`Use \(\Delta=b^2-4ac\), then \[t=\frac{-b\pm\sqrt\Delta}{2a}\] to find the roots.`);
  assert.equal(mathCount(html), 2);
  assert.equal((html.match(/class="katex-display"/g) ?? []).length, 1);
  assert.match(html, /<p>Use /);
  assert.match(html, /<p>to find the roots\.<\/p>/);
  assert.match(html, /<annotation encoding="application\/x-tex">\\Delta=b\^2-4ac<\/annotation>/);
  assert.match(html, /<annotation encoding="application\/x-tex">t=\\frac\{/);
});

test('completing-the-square explanation renders all equations in paragraphs and lists', () => {
  // Synthetic regression fixture uses the structure and algebra of tutor replies.
  const source = String.raw`**Complete the square.** Begin with \(at^2+bt+c=0\), where \(a\ne0\).

Multiply by \(4a\), then add \(b^2\) to both sides:
\[
4a^2t^2+4abt+b^2=b^2-4ac.
\]
Thus \((2at+b)^2\) equals the discriminant:
\[
\boxed{(2at+b)^2=\Delta},\qquad \Delta=b^2-4ac.
\]

- If \(\Delta<0\), there are no real roots.
- If \(\Delta=0\), solve \(2at+b=0\).
- If \(\Delta>0\), solve \(2at+b=\pm\sqrt\Delta\).

For \(\Delta\ge0\), subtract \(b\) and divide by \(2a\):
\[
\boxed{t=\frac{-b\pm\sqrt\Delta}{2a}}.
\]`;
  const html = render(source);
  assert.equal(mathCount(html), 16);
  assert.equal((html.match(/class="katex-display"/g) ?? []).length, 3);
  assert.equal((html.match(/<li>/g) ?? []).length, 3);
  assert.match(html, /<strong>Complete the square\.<\/strong>/);
  assert.match(html, /\\boxed\{t=\\frac\{-b\\pm\\sqrt\\Delta\}\{2a\}\}/);
});

test('existing dollar math, including delimiters inside it, stays unchanged', () => {
  const source = String.raw`$x^2$ and $$y^2$$

$$
\begin{aligned}a&=b\\c&=d\end{aligned}
$$

$\text{literal \( and \[}$`;
  assert.equal(normalizeMathDelimiters(source), source);
  assert.equal(mathCount(render('$x^2$ and $$y^2$$\n\n$$\ny^2\n$$')), 3);
});

test('multiline dollar equations keep their first line and do not consume following prose or equations', () => {
  const source = String.raw`### A quadratic model
$$f(x)=3x^2
\quad\Rightarrow\quad f'(x)=6x
\quad\Rightarrow\quad f''(x)=6.$$
The derivative is a rate of change.
$$f(2)=12.$$
**Check the units** before continuing.`;
  const html = render(source);
  assert.equal(mathCount(html), 2);
  assert.match(html, /<annotation encoding="application\/x-tex">f\(x\)=3x\^2\n/);
  assert.match(html, /<p>The derivative is a rate of change\./);
  assert.match(html, /<strong>Check the units<\/strong> before continuing\./);
  const normalized = normalizeMathDelimiters(source);
  assert.equal(normalizeMathDelimiters(normalized), normalized);
});

test('multiline dollar equations preserve lists, quotations, row separators and Windows line endings', () => {
  const source = String.raw`- Differentiate: $$f(x)=3x^2
  \quad f'(x)=6x.$$ Then check.
- Another step.

> $$\begin{aligned}a&=b\\[4pt]
> c&=d\end{aligned}
> $$ After the equation.`.replace(/\n/g, '\r\n');
  const html = render(source);
  assert.equal(mathCount(html), 2);
  assert.equal((html.match(/<li>/g) ?? []).length, 2);
  assert.match(html, /<li>[\s\S]*Then check\.<\/p>\s*<\/li>/);
  assert.match(html, /<blockquote>[\s\S]*After the equation\.<\/p>\s*<\/blockquote>/);
  assert.ok(html.includes(String.raw`a&amp;=b\\[4pt]`));
});

test('multiline dollar examples inside code and escaped dollar signs remain literal', () => {
  const source = ['```latex', '$$f(x)=3x^2', String.raw`\quad f'(x)=6x.$$`, '```',
    '`$$first\nsecond$$`', String.raw`Pay \$5 and \$10.`, '$x^2$',
    '$$unfinished'].join('\n\n');
  assert.equal(normalizeMathDelimiters(source), source);
});

test('same-line display math keeps surrounding list items and blockquotes intact', () => {
  const html = render(String.raw`- Start with \[x^2=4\] and solve.
- Check the roots.

> In a quotation, \[y^2=9\] then continue.`);
  assert.equal(mathCount(html), 2);
  assert.equal((html.match(/class="katex-display"/g) ?? []).length, 2);
  assert.equal((html.match(/<li>/g) ?? []).length, 2);
  assert.match(html, /<li>[\s\S]*and solve\.<\/p>\s*<\/li>/);
  assert.match(html, /<blockquote>[\s\S]*then continue\.<\/p>\s*<\/blockquote>/);
});

test('inline code and backtick or tilde fenced code preserve literal delimiters', () => {
  const source = [
    String.raw`Inline \(x\) and ` + '`' + String.raw`\(example\) \[example\]` + '`',
    '````latex', String.raw`\(a\) \[b\]`, '```', '````',
    '~~~text', String.raw`\(c\) \[d\]`, '~~~',
    '``two ` ticks: \\(e\\)``',
  ].join('\n');
  const normalized = normalizeMathDelimiters(source);
  assert.match(normalized, /Inline \$x\$/);
  assert.ok(normalized.includes(String.raw`\(a\) \[b\]`));
  assert.ok(normalized.includes(String.raw`\(c\) \[d\]`));
  assert.ok(normalized.includes(String.raw`\(example\) \[example\]`));
  assert.equal(mathCount(render(source)), 1);
  const unfinished = '```latex\n' + String.raw`\(x\)`;
  assert.equal(normalizeMathDelimiters(unfinished), unfinished);
});

test('math row separators and escaped closers remain intact', () => {
  const body = String.raw`\begin{aligned}a&=b\\c&=d\\[4pt]e&=f\end{aligned}`;
  const source = `\\[${body}\\]`;
  assert.equal(normalizeMathDelimiters(source), `\n\n$$\n${body}\n$$\n\n`);
  assert.equal(mathCount(render(source)), 1);
  const escapedCloser = String.raw`\[a\\]b\]`;
  assert.equal(normalizeMathDelimiters(escapedCloser), '\n\n$$\n' + String.raw`a\\]b` + '\n$$\n\n');
});

test('indented code keeps literal math delimiters', () => {
  const source = '    ' + String.raw`\(literal\) \[literal\]` + '\n\n\t' + String.raw`\(also literal\)`;
  assert.equal(normalizeMathDelimiters(source), source);
  const html = render(source);
  assert.equal(mathCount(html), 0);
  assert.match(html, /<pre><code>/);
});

test('ordinary brackets, escaped delimiters and incomplete math are not inferred', () => {
  const source = String.raw`Let f(x) = x^2, use [a, b], pay \$5, or write \\(literal\\). Unfinished \(x and \[y.`;
  assert.equal(normalizeMathDelimiters(source), source);
  assert.equal(mathCount(render(source)), 0);
});

test('GFM tables retain semantic headers, alignment and inline LaTeX inside a scrollable wrapper', () => {
  const html = render(String.raw`| Rhythm | Fraction | Count |
| :--- | :---: | ---: |
| Whole note | \(\frac{4}{4}\) | $4$ |
| Half note | \(\frac{2}{4}\) | $2$ |`);
  assert.match(html, /<div class="markdown-table" role="region" aria-label="Table" tabindex="0"><table>/);
  assert.match(html, /<thead>\s*<tr>\s*<th style="text-align:left">Rhythm<\/th>/);
  assert.match(html, /<th style="text-align:center">Fraction<\/th>/);
  assert.match(html, /<th style="text-align:right">Count<\/th>/);
  assert.match(html, /<tbody>\s*<tr>\s*<td style="text-align:left">Whole note<\/td>/);
  assert.equal(mathCount(html), 4);
  assert.match(html, /<annotation encoding="application\/x-tex">\\frac\{2\}\{4\}<\/annotation>/);
  assert.doesNotMatch(html, /\| :---/);
});

test('plot fences become a plot segment holding the exact block, untouched by math normalization', () => {
  const block = 'y = a x^2 { label: "$y$" }\na = 1 in [0, 4]';
  const source = 'Try this:\n\n```plot\n' + block + '\n```\n\n```js\nconst $x = 1;\n```';
  assert.equal(normalizeMathDelimiters(source), source);
  const parts = segments(source);
  assert.deepEqual(parts.map(part => part.kind), ['html', 'plot', 'html']);
  assert.equal(parts[1].kind === 'plot' ? parts[1].source : undefined, block);
  const html = render(source);
  assert.match(html, /<pre><code class="language-js">const \$x = 1;\n<\/code><\/pre>/);
  assert.equal(mathCount(html), 0);
});

test('inline Markdown renders math and emphasis on one line, without blocks or raw HTML', () => {
  const html = inlineMarkdown('$\\frac{du}{dx}$ should be **$197 - 68x$** <img src=x onerror=alert(1)>', h => h);
  assert.match(html, /class="katex"/);
  assert.match(html, /<strong>/);
  assert.doesNotMatch(html, /<p>|<img/);
});

test('inline maths keeps the punctuation after it on the same line', () => {
  const joiner = '\u2060';
  assert.equal(normalizeMathDelimiters('multiplying $x$. What role'), `multiplying $x$${joiner}. What role`);
  assert.equal(normalizeMathDelimiters(String.raw`as \(dx\), then`), `as $dx$${joiner}, then`);
  assert.equal(normalizeMathDelimiters('$x$ and $y$'), '$x$ and $y$');
  const once = normalizeMathDelimiters('$x$.');
  assert.equal(normalizeMathDelimiters(once), once);
  const html = render('In $dx$, $d$ is not a number multiplying $x$. What role does it play?');
  assert.equal(mathCount(html), 3);
  assert.equal((html.match(/<span class="math-nowrap"><span class="katex">/g) ?? []).length, 2);
  assert.ok(html.includes('</span>.</span> What role'));
  assert.ok(!html.includes(joiner));
  assert.ok(inlineMarkdown('so $x$, then', h => h).includes('<span class="math-nowrap"><span class="katex">'));
});
