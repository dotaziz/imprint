import type { PracticeItem } from '../shared/practice.js';
import type { DocumentChunk, SearchHit } from '../shared/search.js';
import type { GradingSource } from './practice-service.js';

type Search = { chunks(ids: string[]): DocumentChunk[]; search(raw: unknown): Promise<{ hits: SearchHit[] }> };

const MAX_SOURCES = 6, SEARCHED = 3, MAX_CHARS = 1_500;

const clip = (text: string) => text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}…` : text;

/** The passages an answer is graded against: the item's own indexed chunks, then the passages closest to the question, then those closest to the answer's claims, within its learning or document. */
export function gradingSources(search: Search, titleOf: (documentId: string) => string | undefined = () => undefined) {
  return async (item: PracticeItem, prompt: string, answerText?: string): Promise<GradingSource[]> => {
    const own = search.chunks(item.chunkIds ?? []);
    const scope = item.learningId ? { learningId: item.learningId } : item.citation.documentId ? { documentId: item.citation.documentId } : null;
    const queries = [...new Set([prompt, answerText ?? ''].map(q => q.trim().slice(0, 2_000)).filter(Boolean))];
    const found = scope ? await Promise.all(queries.map(q => search.search({ q, ...scope, kinds: ['page', 'point'], limit: SEARCHED }).then(r => r.hits, () => []))) : [];
    const seen = new Set<string>();
    return [...own, ...found.flat().map(hit => ({ id: hit.chunkId, documentId: hit.documentId, kind: hit.kind, text: hit.text, fromPage: hit.fromPage, toPage: hit.toPage }))]
      .filter(chunk => !seen.has(chunk.id) && seen.add(chunk.id))
      .slice(0, MAX_SOURCES)
      .map(chunk => { const documentTitle = titleOf(chunk.documentId); return { id: chunk.id, kind: chunk.kind, text: clip(chunk.text), fromPage: chunk.fromPage, toPage: chunk.toPage, ...(documentTitle ? { documentTitle } : {}) }; });
  };
}
