/** Places in a rendered Markdown or text page, counted in visible (non-whitespace) characters, as shared/epub.ts counts them. */

const strip = (text: string) => text.replace(/\s+/g, '');

/** Where wanted starts in text, both without whitespace; the occurrence nearest to near wins. -1 when absent. */
export function nearestAt(text: string, wanted: string, near = 0): number {
  if (!wanted) return -1;
  let best = -1;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    if (best < 0 || Math.abs(at - near) < Math.abs(best - near)) best = at;
    if (at > near) break;
  }
  return best;
}

function textNodes(root: Element) {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

/** Visible characters in root before this point. */
export function visibleOffset(root: Element, container: Node, offset: number) {
  const before = root.ownerDocument.createRange();
  before.setStart(root, 0);
  try { before.setEnd(container, offset); } catch { return 0; }
  let count = 0;
  for (const node of textNodes(root)) {
    if (node === container) return count + strip(node.data.slice(0, offset)).length;
    if (before.intersectsNode(node)) count += strip(node.data).length;
  }
  return count;
}

/** The range in root holding quote, ignoring whitespace; near (visible characters) picks between repeats. */
export function quoteRange(root: Element, quote: string, near?: number): Range | null {
  const places: [Text, number][] = [];
  let visible = '';
  for (const node of textNodes(root)) for (let i = 0; i < node.data.length; i++) {
    if (/\s/.test(node.data[i])) continue;
    places.push([node, i]);
    visible += node.data[i];
  }
  const wanted = strip(quote), at = nearestAt(visible, wanted, near);
  if (at < 0) return null;
  const [startNode, startOffset] = places[at], [endNode, endOffset] = places[at + wanted.length - 1];
  const range = root.ownerDocument.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset + 1);
  return range;
}
