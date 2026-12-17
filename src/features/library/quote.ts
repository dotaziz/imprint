import type { QuoteAnchor } from '../../../shared/library';

const contextLength = 48, maxExact = 400;
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

export function quoteIn(pageText: string, exact: string): QuoteAnchor | undefined {
  const page = squash(pageText), quote = squash(exact).slice(0, maxExact);
  if (!quote) return undefined;
  const at = page.indexOf(quote);
  return at < 0 ? { exact: quote, prefix: '', suffix: '' } : {
    exact: quote,
    prefix: page.slice(Math.max(0, at - contextLength), at).trimStart(),
    suffix: page.slice(at + quote.length, at + quote.length + contextLength).trimEnd(),
  };
}

export function selectedText(root: HTMLElement) {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const text = squash(selection.toString());
  if (!text) return null;
  const node = range.endContainer;
  return { text, element: node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement };
}

/** Groups elements into lines by their top edge and returns the lowest line fully inside the viewport. */
export function lastVisibleLine(elements: Iterable<Element>, viewport: DOMRect) {
  const lines = new Map<number, { text: string; element: Element; left: number }[]>();
  for (const element of elements) {
    const box = element.getBoundingClientRect();
    if (!box.height || box.top < viewport.top || box.bottom > viewport.bottom || !element.textContent?.trim()) continue;
    const key = Math.round(box.top / 4);
    lines.set(key, [...lines.get(key) ?? [], { text: element.textContent, element, left: box.left }]);
  }
  const last = [...lines.entries()].sort(([a], [b]) => b - a)[0]?.[1];
  if (!last) return null;
  last.sort((a, b) => a.left - b.left);
  return { text: squash(last.map(part => part.text).join(' ')), element: last.at(-1)!.element };
}
