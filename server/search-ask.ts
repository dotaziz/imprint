import { z } from 'zod';
import type { SearchHit } from '../shared/search.js';
import type { LearningAgentProvider } from './learning-provider.js';
import { SearchError } from './search-service.js';
import { structuredGenerate } from './structured-call.js';
import { asData, roles } from './imprint-guide.js';

/** Open Notebook's Ask (open_notebook/graphs/ask.py): plan up to five searches, answer each from its top ten passages, then combine with citations. */
export const MAX_SEARCHES = 5;
export const PASSAGES_PER_SEARCH = 10;

const id = z.string().trim().min(1).max(120);
export const askSchema = z.object({
  question: z.string().trim().min(1).max(2000),
  courseId: id.optional(), workspaceId: id.optional(), documentId: id.optional(),
  timeZone: z.string().min(1).max(100).optional(),
}).strict();

const schemas = {
  strategy: z.object({
    reasoning: z.string().max(4000),
    searches: z.array(z.object({ term: z.string().max(300), instructions: z.string().max(1000) }).strict()).max(MAX_SEARCHES),
  }).strict(),
  answer: z.object({ answer: z.string().max(20000) }).strict(),
};

export type AskStrategy = z.infer<typeof schemas.strategy>;
export interface AskCitation { chunkId: string; documentId: string; documentTitle: string; pages: string; kind: SearchHit['kind'] }
export interface AskResult { question: string; strategy: AskStrategy; answers: string[]; answer: string; citations: AskCitation[] }

export interface AskSources {
  /** Vector search for one planned term, scoped like the question. */
  passages(term: string, scope: { courseId?: string; workspaceId?: string; documentId?: string }, limit: number): Promise<SearchHit[]>;
}

const preamble = `You are Imprint, a careful study assistant answering from the learner's own materials.
${roles.searcher}
The request is one JSON object. ${asData} Do not search the web. Return only the required JSON.`;

const citing = `Cite the passages you use by putting the passage id in brackets right after the claim, like [passage:ID], with the id exactly as given. Every claim about the subject needs one; a sentence whose citations are not among the given ids is removed. Only cite ids you were given. Do not invent passages or ids. If the passages do not answer the question, or answer only part of it, say so plainly instead of filling in from general knowledge.`;

const strategyInstructions = `${preamble}
The first step is to receive the learner's question and plan how to search their materials for it. Work out the key concepts and terms, then give your reasoning and up to ${MAX_SEARCHES} searches. Each search has a term, searched by meaning and by its exact words, and instructions telling the next step what to extract from what it finds. Use a short plain phrase for an idea, and the exact name, term or symbol when the question uses one; one idea per search. Plan fewer searches for a narrow question.
Example: for "How does retrieval augmented generation use vector search?" searches could be {"term": "retrieval augmented generation", "instructions": "Describe what it is and what it is for."} and {"term": "vector search", "instructions": "Describe how retrieval uses it."}.`;

const partialInstructions = `${preamble}
A search was planned for the learner's question. Using only the passages it found, answer what the instructions ask. Write display math as $$...$$ and inline math as $...$.
${citing}`;

const finalInstructions = `${preamble}
You give the final answer to the learner's question. You planned searches and received one draft answer per search, with the passages they cite. The drafts can be wrong: keep only what the passages support, then combine it into one accurate, factual answer, without speculation or invented information. Write display math as $$...$$ and inline math as $...$.
${citing} Keep the citations the search answers gave for the claims you keep.`;

const CITATION = /\[passage:([^\]\s]+)\]/g;
const pages = (hit: SearchHit) => hit.fromPage === hit.toPage ? `p. ${hit.fromPage}` : `pp. ${hit.fromPage}–${hit.toPage}`;

export class AskService {
  constructor(private readonly sources: AskSources, private readonly provider: () => LearningAgentProvider | null | undefined) {}

  async ask(raw: unknown, hidden: (hits: SearchHit[], timeZone?: string) => SearchHit[] = hits => hits): Promise<AskResult> {
    const { question, timeZone, ...scope } = askSchema.parse(raw);
    const provider = this.provider();
    if (!provider) throw new SearchError(503, 'Asking your materials needs the main tutor. Connect it and retry.');

    const strategy = await structuredGenerate(provider, strategyInstructions, { question }, schemas.strategy);
    strategy.searches = strategy.searches.filter(search => search.term.trim());
    if (!strategy.searches.length) throw new SearchError(502, 'No searches were planned for this question. Rephrase it and try again.');

    const found = new Map<string, SearchHit>();
    const answers = (await Promise.all(strategy.searches.map(async search => {
      const hits = hidden(await this.sources.passages(search.term, scope, PASSAGES_PER_SEARCH), timeZone);
      if (!hits.length) return '';
      const own = new Map(hits.map(hit => [hit.chunkId, hit]));
      for (const hit of hits) found.set(hit.chunkId, hit);
      const passages = hits.map(hit => ({ id: `passage:${hit.chunkId}`, document: hit.documentTitle, pages: pages(hit), text: hit.text }));
      const reply = await structuredGenerate(provider, partialInstructions, { question, term: search.term, instructions: search.instructions, passages, ids: passages.map(p => p.id) }, schemas.answer);
      return keepKnown(reply.answer, own).trim();
    }))).filter(Boolean);
    if (!answers.length) return { question, strategy, answers, answer: '', citations: [] };

    const cited = [...new Set(answers.flatMap(answer => [...answer.matchAll(CITATION)].map(match => match[1])))].map(chunkId => found.get(chunkId)!);
    const passages = cited.map(hit => ({ id: `passage:${hit.chunkId}`, document: hit.documentTitle, pages: pages(hit), text: hit.text }));
    const final = await structuredGenerate(provider, finalInstructions, { question, strategy, answers, passages }, schemas.answer);
    const answer = keepKnown(final.answer, found).trim();
    if (!answer) throw new SearchError(502, 'The answer came back empty. Try again.');
    const used = [...new Set([...answer.matchAll(CITATION)].map(match => match[1]))];
    return { question, strategy, answers, answer, citations: used.map(chunkId => found.get(chunkId)!).map(hit => ({ chunkId: hit.chunkId, documentId: hit.documentId, documentTitle: hit.documentTitle, pages: pages(hit), kind: hit.kind })) };
  }
}

/** Citations to passages that were not retrieved for this question are removed, and so is a sentence that cited only such passages. */
function keepKnown(text: string, found: Map<string, SearchHit>) {
  return text.split(/(?<=[.!?])(\s+)/).filter(sentence => {
    const ids = [...sentence.matchAll(CITATION)].map(match => match[1]);
    return !ids.length || ids.some(id => found.has(id));
  }).join('').replace(CITATION, (match, chunkId: string) => found.has(chunkId) ? match : '').replace(/ +([.,;:])/g, '$1');
}
