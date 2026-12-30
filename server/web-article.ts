import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { MaterialError } from './learning-materials.js';

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

const SKIPPED = new Set(['script', 'style', 'noscript', 'template', 'svg', 'nav', 'footer', 'form', 'aside', 'button', 'iframe', 'dialog', 'select', 'input', 'audio', 'video', 'canvas']);
const BLOCKS = new Set(['address', 'article', 'blockquote', 'center', 'dd', 'details', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'ul']);
/** Page furniture named by its class or id. Only small parts are dropped for it, since some sites use such names on the article itself. */
const FURNITURE = /(?:^|[\s_-])(?:comments?|sidebar|share|sharing|social|related|newsletter|cookies?|consent|promo|advert\w*|ads?|breadcrumbs?|editsection|navbox|toc|reflist|references|paywall|subscribe|skip-link|noprint|hatnote|catlinks|portlet|ambox|metadata|navigation-not-searchable|printfooter|siteSub)(?:$|[\s_-])/i;
const FURNITURE_SHARE = 0.3;
const MIN_ARTICLE = 200, MIN_PARAGRAPH = 25, MAX_CELL = 600;

const isElement = (node: Node): node is Element => 'tagName' in node;
const children = (node: Node): Node[] => 'childNodes' in node ? node.childNodes : [];
const attr = (node: Element, name: string) => node.attrs.find(entry => entry.name === name)?.value;
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The page's encoding: its header's, then its own meta tag's, else UTF-8. */
export function decodePage(bytes: Buffer, contentType: string): string {
  const named = /charset=["']?([\w-]+)/i;
  const charset = named.exec(contentType)?.[1] ?? named.exec(bytes.subarray(0, 2048).toString('latin1'))?.[1] ?? 'utf-8';
  try { return new TextDecoder(charset).decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

/** The article in a web page as Markdown, without menus, comments, pictures or links' addresses. Throws when there is nothing to read. */
export function webArticle(html: string): { title: string; markdown: string } {
  const lengths = new Map<Node, number>();
  const measure = (node: Node): number => {
    if (isElement(node) && SKIPPED.has(node.tagName)) return 0;
    const own = node.nodeName === '#text' && 'value' in node ? squash(node.value).length : 0;
    const total = children(node).reduce((sum, child) => sum + measure(child), own);
    lengths.set(node, total);
    return total;
  };
  const root = parse(html);
  const page = measure(root);
  const length = (node: Node) => lengths.get(node) ?? 0;
  const skipped = (node: Node) => isElement(node) && (SKIPPED.has(node.tagName) || attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true' || attr(node, 'role') === 'navigation'
    || /display:\s*none/i.test(attr(node, 'style') ?? '') && !hasMath(node)
    || length(node) < page * FURNITURE_SHARE && FURNITURE.test(`${attr(node, 'class') ?? ''} ${attr(node, 'id') ?? ''}`));
  const all: Element[] = [];
  const collect = (node: Node) => { if (isElement(node)) all.push(node); if (!skipped(node)) children(node).forEach(collect); };
  collect(root);

  const article = pickArticle(all, length) ?? all.find(node => node.tagName === 'body');
  const markdown = article ? blocks(article, skipped).join('\n\n').replace(/\n{3,}/g, '\n\n').trim() : '';
  if (markdown.length < MIN_ARTICLE) throw new MaterialError('There is no article to read at this address. If the page needs a sign-in, save it as a PDF and add that.');

  const meta = all.find(node => node.tagName === 'meta' && attr(node, 'property') === 'og:title');
  const plain = (tag: string) => { const node = all.find(entry => entry.tagName === tag); return node ? squash(textOf(node)) : ''; };
  // og:title often adds the site's name to the heading.
  const shared = squash((meta && attr(meta, 'content')) ?? ''), heading = plain('h1');
  const title = heading && (!shared || shared.startsWith(heading)) ? heading : shared || plain('title');
  return { title: title.slice(0, 200), markdown: markdown.startsWith('# ') || !title ? markdown : `# ${escape(title)}\n\n${markdown}` };
}

/** The page's one article or main part; otherwise the element whose own paragraphs hold the most text. */
function pickArticle(all: Element[], length: (node: Node) => number): Element | undefined {
  const largest = (nodes: Element[]) => nodes.sort((a, b) => length(b) - length(a))[0];
  const main = largest(all.filter(node => node.tagName === 'main' || attr(node, 'role') === 'main'));
  const article = largest(all.filter(node => node.tagName === 'article'));
  // Many short articles are a list of teasers, or comments under the real text.
  if (article && length(article) >= MIN_ARTICLE && (!main || length(article) * 2 > length(main))) return article;
  if (main && length(main) >= MIN_ARTICLE) return main;
  const scores = new Map<Element, number>();
  for (const node of all) {
    if (node.tagName !== 'p' || length(node) < MIN_PARAGRAPH) continue;
    const parent = node.parentNode, above = parent && 'parentNode' in parent ? parent.parentNode : null;
    if (parent && isElement(parent)) scores.set(parent, (scores.get(parent) ?? 0) + length(node));
    if (above && isElement(above)) scores.set(above, (scores.get(above) ?? 0) + length(node) / 2);
  }
  return [...scores].sort((a, b) => b[1] - a[1])[0]?.[0];
}

function textOf(node: Node): string {
  return node.nodeName === '#text' && 'value' in node ? node.value : children(node).map(textOf).join('');
}
const hasMath = (node: Node): boolean => isElement(node) && node.tagName === 'math' || children(node).some(hasMath);
const escape = (text: string) => text.replace(/[\\`*<$]|(?<!\w)_|_(?!\w)/g, '\\$&');

/** The TeX a formula was written in when the page keeps it, else TeX for the common parts of its MathML. */
function mathSource(node: Element): string {
  const written = (at: Node): string | undefined => {
    if (isElement(at) && at.tagName === 'annotation' && attr(at, 'encoding') === 'application/x-tex') return textOf(at);
    for (const child of children(at)) { const found = written(child); if (found) return found; }
    return undefined;
  };
  // Wikipedia keeps it in a data attribute.
  const kept = /"extsrc":("(?:[^"\\]|\\.)*")/.exec(attr(node, 'data-mw') ?? '')?.[1];
  const source = written(node) ?? (kept ? JSON.parse(kept) as string : attr(node, 'alttext')) ?? tex(node);
  return source.trim().replace(/^\{\\displaystyle\s+([\s\S]*)\}$/, '$1').replace(/\s*\n\s*/g, ' ').trim();
}

function tex(node: Node): string {
  if (!isElement(node)) return node.nodeName === '#text' ? squash(textOf(node)) : '';
  const [a = '', b = '', c = ''] = children(node).filter(isElement).map(tex);
  switch (node.tagName) {
    case 'msup': return `{${a}}^{${b}}`;
    case 'msub': return `{${a}}_{${b}}`;
    case 'msubsup': return `{${a}}_{${b}}^{${c}}`;
    case 'mfrac': return `\\frac{${a}}{${b}}`;
    case 'mroot': return `\\sqrt[${b}]{${a}}`;
    case 'msqrt': return `\\sqrt{${children(node).map(tex).join('')}}`;
    case 'mtext': return `\\text{${squash(textOf(node))}}`;
    default: return children(node).map(tex).join('');
  }
}

const RAISED: Record<string, string> = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', n: 'ⁿ' };

function inline(node: Node, skipped: (node: Node) => boolean): string {
  if (node.nodeName === '#text' && 'value' in node) return escape(node.value.replace(/\s+/g, ' '));
  if (!isElement(node) || skipped(node)) return '';
  if (node.tagName === 'br') return '\n';
  if (node.tagName === 'math') { const source = mathSource(node); return source && `$${source}$`; }
  if (node.tagName === 'code' || node.tagName === 'kbd' || node.tagName === 'samp') { const code = squash(textOf(node)).replaceAll('`', "'"); return code && `\`${code}\``; }
  // Footnote numbers, such as [3].
  if (node.tagName === 'sup' && /^\[?[\w\s]{1,8}\]?$/.test(textOf(node).trim()) && children(node).some(child => isElement(child) && (child.tagName === 'a' || child.tagName === 'span'))) return '';
  const content = children(node).map(child => inline(child, skipped)).join('');
  if (node.tagName === 'sup' && content && [...content.trim()].every(letter => letter in RAISED)) return [...content.trim()].map(letter => RAISED[letter]).join('');
  const mark = node.tagName === 'strong' || node.tagName === 'b' ? '**' : node.tagName === 'em' || node.tagName === 'i' ? '*' : '';
  const words = content.trim();
  return mark && words && !words.includes('\n') ? content.replace(words, () => mark + words + mark) : content;
}

const lines = (text: string) => text.split('\n').map(line => line.replace(/\s+/g, ' ').trim());
/** Two line breaks in a row are how older pages write a new paragraph. */
const paragraph = (text: string) => lines(text).join('\n').split(/\n{2,}/).filter(Boolean).map(part => part.split('\n').join('  \n')
  // A paragraph that starts like a list or heading is still one.
  .replace(/^(\d+)([.)]) /, '$1\\$2 ').replace(/^([#+-]) /, '\\$1 ')).join('\n\n');

/** Runs of text between block elements become paragraphs of their own. */
function blocks(node: Node, skipped: (node: Node) => boolean): string[] {
  const out: string[] = [];
  let run = '';
  const flush = () => { const text = paragraph(run); if (text) out.push(text); run = ''; };
  const within = (child: Node): boolean => isElement(child) && (BLOCKS.has(child.tagName) || child.tagName !== 'math' && children(child).some(within));
  for (const child of children(node)) {
    if (skipped(child)) continue;
    if (!within(child)) { run += inline(child, skipped); continue; }
    flush();
    out.push(...block(child as Element, skipped));
  }
  flush();
  return out;
}

function block(node: Element, skipped: (node: Node) => boolean): string[] {
  const line = () => lines(inline({ ...node, tagName: 'span' } as Element, skipped)).filter(Boolean).join(' ');
  if (/^h[1-6]$/.test(node.tagName)) { const text = line(); return text ? [`${'#'.repeat(Number(node.tagName[1]))} ${text}`] : []; }
  switch (node.tagName) {
    case 'hr': return ['---'];
    case 'pre': { const code = textOf(node).replace(/^\n|\s+$/g, ''); const fence = code.includes('```') ? '````' : '```'; return code ? [`${fence}\n${code}\n${fence}`] : []; }
    case 'blockquote': return [blocks(node, skipped).join('\n\n').split('\n').map(text => `> ${text}`.trimEnd()).join('\n')].filter(text => text.length > 1);
    case 'ul': case 'ol': {
      const items = children(node).filter((child): child is Element => isElement(child) && !skipped(child)).map(child => blocks(child, skipped).join('\n\n')).filter(Boolean);
      return items.length ? [items.map((item, index) => { const bullet = node.tagName === 'ol' ? `${index + 1}. ` : '- '; return bullet + item.replace(/\n(?=.)/g, `\n${' '.repeat(bullet.length)}`); }).join('\n')] : [];
    }
    case 'table': return table(node, skipped);
    default: return blocks(node, skipped);
  }
}

function table(node: Element, skipped: (node: Node) => boolean): string[] {
  const rows: string[][] = [];
  let layout = false;
  const walk = (at: Node) => {
    for (const child of children(at)) {
      if (!isElement(child) || skipped(child)) continue;
      if (child.tagName === 'table') layout = true;
      if (child.tagName !== 'tr') { walk(child); continue; }
      const cells = children(child).filter((cell): cell is Element => isElement(cell) && (cell.tagName === 'td' || cell.tagName === 'th'));
      for (const cell of cells) if (squash(textOf(cell)).length > MAX_CELL || children(cell).some(function deep(inner: Node): boolean { return isElement(inner) && inner.tagName === 'table' || children(inner).some(deep); })) layout = true;
      rows.push(cells.map(cell => squash(blocks(cell, skipped).join(' ').replace(/\n/g, ' ')).replaceAll('|', '\\|')));
    }
  };
  walk(node);
  const width = Math.max(0, ...rows.map(row => row.length));
  // One column, tables within tables and cells full of prose are a page's layout and not data.
  if (width < 2 || layout) return children(node).flatMap(child => isElement(child) ? blocks(child, skipped) : []);
  const text = (row: string[]) => `| ${Array.from({ length: width }, (_, index) => row[index] ?? '').join(' | ')} |`;
  const filled = rows.filter(row => row.some(Boolean));
  return filled.length ? [[text(filled[0]), `|${' --- |'.repeat(width)}`, ...filled.slice(1).map(text)].join('\n')] : [];
}
