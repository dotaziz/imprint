import DOMPurify from 'dompurify';
import { Marked, type Token, type Tokens, type TokensList } from 'marked';
import markedKatex from 'marked-katex-extension';
import { buttonVariants } from './components/ui/button-variants';

/** Match the workspace's public relative-path rules without resolving arbitrary URLs. */
export function workspaceDocumentPath(href: string | undefined | null): string | null {
  if (!href) return null;
  const path = href.startsWith('./') ? href.slice(2) : href;
  if (path.length > 500) return null;
  if (path === 'TUTOR.md' || path === 'USER.md') return path;
  const parts = path.split('/');
  return parts.length > 1 && parts[0] === 'memories' && parts.at(-1)!.endsWith('.md') &&
    parts.every(part => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part) && !part.endsWith('.')) ? path : null;
}

function isEscaped(source: string, position: number) {
  let slashes = 0;
  while (position > 0 && source[--position] === '\\') slashes++;
  return slashes % 2 === 1;
}

function closingRun(source: string, from: number, marker: string, length: number) {
  for (let position = from; position < source.length; position++) {
    if (source[position] !== marker || (marker === '$' && isEscaped(source, position))) continue;
    let end = position + 1;
    while (source[end] === marker) end++;
    if (end - position === length) return end;
    position = end - 1;
  }
  return -1;
}

/** Punctuation that belongs to the maths before it. */
const TRAILING_PUNCTUATION = /^[.,;:!?)\]]/;
/**
 * Marks inline maths followed by punctuation with a word joiner (U+2060) at render time. KaTeX ends in an
 * inline-block, which browsers may wrap after even with the joiner, so keepMathPunctuation then wraps the maths and
 * its punctuation in a no-wrap span and drops the marker.
 */
const glue = (source: string, end: number) => (TRAILING_PUNCTUATION.test(source.slice(end, end + 1)) ? '\u2060' : '');

function displayMath(source: string, position: number, math: string) {
  const line = source.slice(source.lastIndexOf('\n', position - 1) + 1, position);
  // Continue the current list/quote rather than ending it when inserting a block.
  const prefix = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)?/.exec(line)![0]
    .replace(/[^\s>]/g, ' ');
  const body = math.split('\n').map(line => prefix && line.startsWith(prefix) ? line.slice(prefix.length) : line)
    .join('\n').trim().split('\n').map(line => prefix + line).join('\n');
  return `\n${prefix}\n${prefix}$$\n${body}\n${prefix}$$\n${prefix}\n${prefix}`;
}

/** Adapt standard LaTeX delimiters at render time; never rewrite saved messages.
 * Code and math contents stay opaque, including their backslashes. Multiline
 * dollar math needs standalone fences so Markdown cannot mistake its first
 * equation line for fence metadata or consume later prose as equation content.
 */
export function normalizeMathDelimiters(source: string): string {
  let result = '';
  for (let position = 0; position < source.length;) {
    // Consume whole fenced blocks, including an unfinished final block.
    if (position === 0 || source[position - 1] === '\n') {
      const indentedCode = /^(?: {4}|\t)[^\n]*(?:\n|$)/.exec(source.slice(position));
      if (indentedCode) {
        result += indentedCode[0];
        position += indentedCode[0].length;
        continue;
      }
      const fence = /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/.exec(source.slice(position));
      if (fence) {
        const start = position + fence[0].length;
        const closing = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*(?:\\r?\\n|$)`, 'gm');
        closing.lastIndex = start;
        const match = closing.exec(source);
        const end = match ? match.index + match[0].length : source.length;
        result += source.slice(position, end);
        position = end;
        continue;
      }
    }

    const marker = source[position];
    if (marker === '`' || marker === '$') {
      let end = position + 1;
      while (source[end] === marker) end++;
      const closing = closingRun(source, end, marker, end - position);
      if (marker === '$' && end - position === 2 && closing !== -1) {
        const math = source.slice(end, closing - 2);
        const line = source.slice(source.lastIndexOf('\n', position - 1) + 1, position);
        const standalone = /^[\t >]*$/.test(line) && /^[\t ]*\r?\n/.test(math)
          && /\r?\n[\t >]*$/.test(math) && /^[\t ]*(?:\r?\n|$)/.test(source.slice(closing));
        if (math.includes('\n') && !standalone) {
          result += displayMath(source, position, math);
          position = closing;
          continue;
        }
      }
      // Unmatched punctuation is ordinary Markdown, not a protected span.
      if (closing !== -1) end = closing;
      result += source.slice(position, end) + (marker === '$' && closing !== -1 ? glue(source, end) : '');
      position = end;
      continue;
    }

    if (marker === '\\') {
      const delimiter = source[position + 1];
      if (delimiter === '(' || delimiter === '[') {
        const closing = delimiter === '(' ? '\\)' : '\\]';
        let end = source.indexOf(closing, position + 2);
        while (end !== -1 && isEscaped(source, end)) end = source.indexOf(closing, end + 2);
        if (end !== -1) {
          const math = source.slice(position + 2, end);
          // Display delimiters need their own Markdown block, even in prose.
          result += delimiter === '(' ? `$${math}$${glue(source, end + 2)}` : displayMath(source, position, math);
          position = end + 2;
          continue;
        }
      }
      // Preserve escaped punctuation and paired backslashes verbatim.
      result += source.slice(position, position + 2);
      position += 2;
      continue;
    }

    result += marker;
    position++;
  }
  return result;
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const workspaceLinkClass = buttonVariants({ variant: 'plain' }) + ' workspace-document-link';

function createMarked(workspaceLinks: boolean) {
  const marked = new Marked({ gfm: true });
  marked.use(markedKatex({ throwOnError: false, nonStandard: true }));
  marked.use({
    renderer: {
      // react-markdown never rendered raw HTML; show it as text.
      html: ({ text }: Tokens.HTML | Tokens.Tag) => escapeHtml(text),
      link({ href, title, tokens }: Tokens.Link) {
        const content = this.parser.parseInline(tokens);
        const path = workspaceDocumentPath(href);
        const titleAttribute = title ? ` title="${escapeHtml(title)}"` : '';
        if (!path) {
          const external = /^(?:https?:)?\/\//i.test(href || '');
          return `<a href="${escapeHtml(href)}"${titleAttribute}${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${content}</a>`;
        }
        // A note's own workspace references stay text, preventing nested dialogs
        // and accidental navigation while reading the original reference.
        if (!workspaceLinks) return `<span title="${escapeHtml(path)}">${content}</span>`;
        return `<button type="button" data-slot="button" data-variant="plain" class="${workspaceLinkClass}" data-workspace-path="${escapeHtml(path)}" title="${escapeHtml(title || 'Read ' + path)}" aria-haspopup="dialog">${content}</button>`;
      },
    },
  });
  return marked;
}

// marked's postprocess hook only runs for marked.parse(), not for the parser() calls below, so tables are finished here.
// Raw HTML is escaped by the renderer, so these tags can only come from Markdown tables.
const finishTables = (html: string) => html
  .replace(/<(th|td) align="(left|center|right)">/g, '<$1 style="text-align:$2">')
  .replace(/<table>/g, '<div class="markdown-table" role="region" aria-label="Table" tabindex="0"><table>')
  .replace(/<\/table>/g, '</table></div>');
const renderers = { links: createMarked(true), text: createMarked(false) };

const KATEX_OPEN = '<span class="katex">';
/** Keeps "$x$." together: no line starts with the full stop. Works backwards so earlier indices stay valid. */
export function keepMathPunctuation(html: string): string {
  for (let at = html.lastIndexOf('\u2060'); at !== -1; at = html.lastIndexOf('\u2060', at - 1)) {
    const start = html.lastIndexOf(KATEX_OPEN, at);
    const punctuation = html[at + 1] ?? '';
    if (start === -1 || !html.endsWith('</span>', at) || !TRAILING_PUNCTUATION.test(punctuation)) continue;
    html = `${html.slice(0, start)}<span class="math-nowrap">${html.slice(start, at)}${punctuation}</span>${html.slice(at + 2)}`;
    if (at === 0) break;
  }
  return html;
}
const finishHtml = (html: string) => keepMathPunctuation(finishTables(html));

/** A top-level piece of a message: rendered HTML, or a fenced block that becomes a component. */
export type MarkdownSegment =
  | { kind: 'html'; html: string }
  | { kind: 'plot'; source: string }
  | { kind: 'plugin'; type: string; source: string; fallback: string };

function sanitizeHtml(html: string) {
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target'], USE_PROFILES: { html: true, mathMl: true, svg: true } });
}

/**
 * Lexes a message into segments. Consecutive ordinary blocks share one HTML segment, so their DOM is flat like
 * react-markdown's. `ownsLanguage` says whether a running plugin renders a fenced block of that language.
 * `sanitize` defaults to DOMPurify; Node tests, which have no DOM, pass their own.
 */
export function markdownSegments(source: string, options: { workspaceLinks: boolean; ownsLanguage: (language: string) => boolean; sanitize?: (html: string) => string }): MarkdownSegment[] {
  const sanitize = options.sanitize ?? sanitizeHtml;
  const marked = options.workspaceLinks ? renderers.links : renderers.text;
  const tokens = marked.lexer(normalizeMathDelimiters(source));
  const segments: MarkdownSegment[] = [];
  let group: Token[] = [];
  const flush = () => {
    if (!group.length) return;
    const list = Object.assign(group, { links: tokens.links }) as TokensList;
    segments.push({ kind: 'html', html: sanitize(finishHtml(marked.parser(list))) });
    group = [];
  };
  for (const token of tokens) {
    const language = token.type === 'code' ? (token as Tokens.Code).lang?.trim().split(/\s+/)[0] : undefined;
    if (token.type === 'code' && language === 'plot') {
      flush();
      segments.push({ kind: 'plot', source: (token as Tokens.Code).text });
    } else if (token.type === 'code' && language && options.ownsLanguage(language)) {
      flush();
      const list = Object.assign([token], { links: tokens.links }) as TokensList;
      segments.push({ kind: 'plugin', type: language, source: (token as Tokens.Code).text, fallback: sanitize(finishHtml(marked.parser(list))) });
    } else group.push(token);
  }
  flush();
  return segments;
}

/** One line of inline Markdown with math, for short feedback that sits inside a list item or a sentence: no blocks, raw HTML escaped. */
export function inlineMarkdown(source: string, sanitize: (html: string) => string = sanitizeHtml): string {
  return sanitize(keepMathPunctuation(renderers.text.parseInline(normalizeMathDelimiters(source)) as string));
}
