const MIN_QUERY = 2;
const squash = (text: string) => text.replace(/[#*_`>]+/g, '').replace(/\s+/g, ' ').trim();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const termsOf = (query: string) => [...new Set(query.toLowerCase().split(/\s+/).filter(term => term.length >= MIN_QUERY))];

/** About `max` characters of text around the first query term, cut at word boundaries. */
export function excerpt(text: string, query: string, max = 160) {
  const flat = squash(text);
  if (flat.length <= max) return flat;
  const lower = flat.toLowerCase();
  const at = Math.min(...termsOf(query).map(term => lower.indexOf(term)).filter(index => index >= 0), Infinity);
  let start = at === Infinity ? 0 : Math.max(0, at - Math.floor(max / 3));
  if (start > 0) { const space = flat.indexOf(' ', start); start = space >= 0 && space < at ? space + 1 : start; }
  let end = Math.min(flat.length, start + max);
  if (end < flat.length) { const space = flat.lastIndexOf(' ', end); if (space > start) end = space; }
  return (start > 0 ? '…' : '') + flat.slice(start, end) + (end < flat.length ? '…' : '');
}

/** A piece of highlighted text; `marked` pieces render in `<mark>`. */
export type TextPart = { text: string; marked: boolean };

/** The text split so every query term is marked (React's `highlight`, as data for a template). */
export function highlight(text: string, query: string): TextPart[] {
  const terms = termsOf(query);
  if (!terms.length) return [{ text, marked: false }];
  const pattern = new RegExp('(' + terms.map(escape).join('|') + ')', 'gi');
  return text.split(pattern).map((part, index) => ({ text: part, marked: index % 2 === 1 }));
}
