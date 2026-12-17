import { inflateRawSync } from 'node:zlib';
import { posix } from 'node:path';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { HIDDEN_TEXT } from '../shared/epub.js';

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

export class EpubError extends Error {}

export interface EpubText {
  /** In reading order: the spine items found in the manifest. text has a blank line between blocks. */
  sections: { href: string; title?: string; text: string }[];
}

const MAX_ENTRIES = 20_000;
const MAX_UNPACKED = 400 * 1024 * 1024;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const BLOCK = /^(p|div|section|article|aside|header|footer|nav|main|figure|figcaption|h[1-6]|li|dt|dd|tr|td|th|blockquote|pre|br|hr|table|ul|ol|dl)$/;

/** Reads a ZIP's stored and deflated entries from its central directory. */
export function unzip(data: Buffer): Map<string, () => Buffer> {
  let end = -1;
  for (let at = data.length - 22; at >= Math.max(0, data.length - 22 - 0xffff); at--) if (data.readUInt32LE(at) === 0x06054b50) { end = at; break; }
  if (end < 0) throw new EpubError('This file is not a valid EPUB.');
  const count = data.readUInt16LE(end + 10);
  if (count > MAX_ENTRIES) throw new EpubError('This EPUB has too many files.');
  let at = data.readUInt32LE(end + 16);
  const entries = new Map<string, () => Buffer>();
  let unpacked = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== 0x02014b50) throw new EpubError('This EPUB is damaged.');
    const method = data.readUInt16LE(at + 10), compressed = data.readUInt32LE(at + 20), size = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28), extraLength = data.readUInt16LE(at + 30), commentLength = data.readUInt16LE(at + 32);
    const local = data.readUInt32LE(at + 42);
    const name = data.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    at += 46 + nameLength + extraLength + commentLength;
    unpacked += size;
    if (unpacked > MAX_UNPACKED) throw new EpubError('This EPUB is too large once unpacked.');
    entries.set(name, () => {
      if (local + 30 > data.length || data.readUInt32LE(local) !== 0x04034b50) throw new EpubError('This EPUB is damaged.');
      const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
      const raw = data.subarray(start, start + compressed);
      if (method === 0) return raw;
      if (method === 8) return inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
      throw new EpubError('This EPUB uses a compression Imprint cannot read.');
    });
  }
  return entries;
}

/** XHTML is XML: "<a id='x'/>" closes itself. An HTML parser would keep it open, so make every such tag explicit first. */
const explicit = (xml: string) => xml.replace(/<([a-zA-Z][\w:.-]*)(\s[^<>]*?)?\/>/g, (whole, tag: string, attributes = '') =>
  VOID.has(tag.toLowerCase()) ? whole : `<${tag}${attributes}></${tag}>`);
const markup = (xml: string) => parse(explicit(xml));

const isElement = (node: Node): node is Element => 'tagName' in node;
const localName = (element: Element) => element.tagName.toLowerCase().replace(/^.*:/, '');
const attribute = (element: Element, name: string) => element.attrs.find(a => a.name.toLowerCase() === name || a.name.toLowerCase().endsWith(':' + name))?.value;
function* elements(node: Node): Generator<Element> {
  if (isElement(node)) yield node;
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child);
}
const textOf = (node: Node): string => node.nodeName === '#text' && 'value' in node ? node.value
  : 'childNodes' in node ? node.childNodes.map(textOf).join('') : '';
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The body's text, a blank line between blocks. Whitespace differs from the rendered page; visible characters do not. */
export function bodyText(xhtml: string): string {
  const root = markup(xhtml);
  const body = [...elements(root)].find(element => localName(element) === 'body');
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (isElement(node) && HIDDEN_TEXT.has(localName(node))) return;
    if (node.nodeName === '#text' && 'value' in node) { parts.push(node.value); return; }
    if (!('childNodes' in node)) return;
    const block = isElement(node) && BLOCK.test(localName(node));
    if (block) parts.push('\n\n');
    for (const child of node.childNodes) walk(child);
    if (block) parts.push('\n\n');
  };
  if (body) walk(body);
  return parts.join('').split(/\n\s*\n/).map(squash).filter(Boolean).join('\n\n');
}

const resolveIn = (base: string, href: string) => {
  const path = decodeURIComponent(href.split('#')[0]);
  return posix.normalize(posix.join(posix.dirname(base), path)).replace(/^\.\//, '');
};

function tocTitles(read: (path: string) => string | undefined, opfPath: string, manifest: Map<string, { href: string; type: string; properties: string }>, ncxId?: string) {
  const titles = new Map<string, string>();
  const nav = [...manifest.values()].find(item => item.properties.split(/\s+/).includes('nav'));
  const keep = (path: string, title: string) => { if (title && !titles.has(path)) titles.set(path, title.slice(0, 200)); };
  if (nav) {
    const navPath = resolveIn(opfPath, nav.href), source = read(navPath);
    if (source) {
      const tocs = [...elements(markup(source))].filter(element => localName(element) === 'nav');
      const toc = tocs.find(element => (attribute(element, 'type') ?? '').split(/\s+/).includes('toc')) ?? tocs[0];
      for (const link of toc ? [...elements(toc)].filter(element => localName(element) === 'a') : []) {
        const href = attribute(link, 'href');
        if (href) keep(resolveIn(navPath, href), squash(textOf(link)));
      }
    }
  }
  const ncx = ncxId ? manifest.get(ncxId) : [...manifest.values()].find(item => item.type === 'application/x-dtbncx+xml');
  if (!titles.size && ncx) {
    const ncxPath = resolveIn(opfPath, ncx.href), source = read(ncxPath);
    for (const point of source ? [...elements(markup(source))].filter(element => localName(element) === 'navpoint') : []) {
      const label = [...elements(point)].find(element => localName(element) === 'text');
      const src = [...elements(point)].find(element => localName(element) === 'content');
      const href = src && attribute(src, 'src');
      if (label && href) keep(resolveIn(ncxPath, href), squash(textOf(label)));
    }
  }
  return titles;
}

export function epubText(data: Buffer): EpubText {
  const entries = unzip(data);
  const read = (path: string) => entries.get(path)?.().toString('utf8');
  const container = read('META-INF/container.xml');
  const rootfile = container && [...elements(markup(container))].find(element => localName(element) === 'rootfile');
  const opfPath = rootfile && attribute(rootfile, 'full-path');
  const opfSource = opfPath && read(opfPath);
  if (!opfPath || !opfSource) throw new EpubError('This EPUB has no readable contents.');
  const opf = [...elements(markup(opfSource))];
  const manifest = new Map(opf.filter(element => localName(element) === 'item').flatMap(item => {
    const id = attribute(item, 'id'), href = attribute(item, 'href');
    return id && href ? [[id, { href, type: attribute(item, 'media-type') ?? '', properties: attribute(item, 'properties') ?? '' }] as const] : [];
  }));
  const spine = opf.find(element => localName(element) === 'spine');
  const order = spine ? [...elements(spine)].filter(element => localName(element) === 'itemref').map(ref => attribute(ref, 'idref')) : [];
  const titles = tocTitles(read, opfPath, manifest, spine && attribute(spine, 'toc'));
  const sections = order.flatMap(idref => {
    const item = idref ? manifest.get(idref) : undefined;
    if (!item) return [];
    const path = resolveIn(opfPath, item.href), source = read(path);
    const text = source && /x?html|xml/.test(item.type || 'xhtml') ? bodyText(source) : '';
    return [{ href: item.href, ...(titles.get(path) ? { title: titles.get(path) } : {}), text }];
  });
  if (!sections.length) throw new EpubError('This EPUB has no readable contents.');
  return { sections };
}
