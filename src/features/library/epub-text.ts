import { HIDDEN_TEXT, type EpubLayout } from '../../../shared/epub';

const visible = (text: string) => text.replace(/\s+/g, '').length;
const hidden = (node: Node, root: Node) => {
  for (let at = node.parentElement; at && at !== root; at = at.parentElement) if (HIDDEN_TEXT.has(at.localName.toLowerCase())) return true;
  return false;
};

function textNodes(doc: Document) {
  const root = doc.body ?? doc.documentElement;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: node => hidden(node, root) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return { root, nodes };
}

/** Visible characters in the section before this point, counted as the server counts them (shared/epub.ts). */
export function visibleBefore(doc: Document, container: Node, offset: number) {
  const { root, nodes } = textNodes(doc);
  const before = doc.createRange();
  before.setStart(root, 0);
  try { before.setEnd(container, offset); } catch { return 0; }
  let count = 0;
  for (const node of nodes) {
    if (node === container) { count += visible(node.data.slice(0, offset)); break; }
    if (before.intersectsNode(node)) count += visible(node.data);
  }
  return count;
}

/** A collapsed range just before the visible character at `count`. */
export function rangeAt(doc: Document, count: number) {
  const { root, nodes } = textNodes(doc);
  const range = doc.createRange();
  range.setStart(root, 0);
  let seen = 0;
  for (const node of nodes) {
    for (let i = 0; i < node.data.length; i++) {
      if (/\s/.test(node.data[i])) continue;
      if (seen === count) { range.setStart(node, i); return range; }
      seen++;
    }
  }
  if (nodes.length) range.setStart(nodes.at(-1)!, nodes.at(-1)!.length);
  return range;
}

/** Imprint's page for a place in a section; a section without text belongs to the page before it. */
export function pageAt(layout: EpubLayout, sectionIndex: number, chars: number) {
  const section = layout.sections[sectionIndex];
  if (!section) return 1;
  if (section.toPage < section.fromPage) return Math.max(1, Math.min(section.fromPage - 1, layout.pageStarts.length));
  let page = section.fromPage;
  while (page < section.toPage && layout.pageStarts[page] <= chars) page++;
  return page;
}

export function sectionOfPage(layout: EpubLayout, page: number) {
  return layout.sections.find(section => section.fromPage <= page && page <= section.toPage);
}
