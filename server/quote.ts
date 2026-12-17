import type { QuoteLocator } from './library-contracts.js';
import { normalizeForMatch, normalizePageText } from './pdf-pages.js';

const minimumQuoteLength = 8;

const joinHyphenation = (text: string) => normalizePageText(text).replace(/(\p{L})-[ \t]*\n\s*(?=\p{Ll})/gu, '$1');

/** Comparison key over normalizeForMatch: also joins line-break hyphenation and folds case, typographic quotes and every hyphen or dash, so "well-\nknown" and "wellknown" meet. */
export const quoteKey = (text: string) => normalizeForMatch(joinHyphenation(text))
  .replace(/[‘’‚‛′`]/g, '\'')
  .replace(/[“”„‟″«»]/g, '"')
  .replace(/[-‐-―−]/g, '')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

export const quoteInText = (quote: string, text: string) => {
  const key = quoteKey(quote);
  return key.length >= minimumQuoteLength && quoteKey(text).includes(key);
};

export const locateQuote: QuoteLocator = (quote, pages) => {
  const key = quoteKey(quote);
  if (key.length < minimumQuoteLength) return null;
  let joined = '';
  const starts: { page: number; at: number }[] = [];
  let previous = '';
  for (const { page, text } of [...pages].sort((a, b) => a.page - b.page)) {
    const pageKey = quoteKey(text);
    if (!pageKey) continue;
    const hyphenated = /\p{L}-\s*$/u.test(previous) && /^\s*\p{Ll}/u.test(text);
    if (joined) joined += hyphenated ? '' : ' ';
    starts.push({ page, at: joined.length });
    joined += pageKey;
    previous = text;
  }
  const index = joined.indexOf(key);
  if (index < 0) return null;
  return [...starts].reverse().find(start => start.at <= index)?.page ?? null;
};
