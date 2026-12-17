/** Chunking as Open Notebook does it (open_notebook/utils/chunking.py): a recursive splitter, 400 tokens, 15% overlap, tiny pieces dropped. */
export const CHUNK_TOKENS = 400;
export const OVERLAP_TOKENS = Math.floor(CHUNK_TOKENS * 0.15);
export const MIN_CHUNK_TOKENS = 5;
/** Bump when chunk boundaries change: every resource is chunked and embedded again. */
export const CHUNKING_VERSION = 2;

const SEPARATORS = ['\n\n', '\n', '. ', ', ', ' ', ''];

/** About four characters per token for English, the usual estimate for BPE and WordPiece vocabularies. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

export interface Splitter { size: number; overlap: number; length: (text: string) => number }
const defaults: Splitter = { size: CHUNK_TOKENS, overlap: OVERLAP_TOKENS, length: estimateTokens };

/** Port of LangChain's RecursiveCharacterTextSplitter with keep_separator=True and strip_whitespace=True. */
export function splitText(text: string, splitter: Splitter = defaults, separators = SEPARATORS): string[] {
  let separator = separators.at(-1)!;
  let rest: string[] = [];
  for (const [i, candidate] of separators.entries()) {
    if (candidate === '') { separator = candidate; break; }
    if (text.includes(candidate)) { separator = candidate; rest = separators.slice(i + 1); break; }
  }
  const chunks: string[] = [];
  let good: string[] = [];
  for (const piece of splitKeeping(text, separator)) {
    if (splitter.length(piece) < splitter.size) { good.push(piece); continue; }
    if (good.length) { chunks.push(...merge(good, splitter)); good = []; }
    if (rest.length) chunks.push(...splitText(piece, splitter, rest));
    else chunks.push(piece);
  }
  if (good.length) chunks.push(...merge(good, splitter));
  return chunks;
}

/** The separator stays at the start of the piece after it, so pieces join back into the original text. */
function splitKeeping(text: string, separator: string): string[] {
  if (separator === '') return [...text];
  const parts = text.split(separator);
  return [parts[0], ...parts.slice(1).map(part => separator + part)].filter(Boolean);
}

function merge(pieces: string[], { size, overlap, length }: Splitter): string[] {
  const chunks: string[] = [];
  const current: string[] = [];
  const lengths: number[] = [];
  let total = 0;
  for (const piece of pieces) {
    const len = length(piece);
    if (total + len > size && current.length) {
      const chunk = current.join('').trim();
      if (chunk) chunks.push(chunk);
      while (total > overlap || (total + len > size && total > 0)) {
        total -= lengths.shift()!;
        current.shift();
      }
    }
    current.push(piece);
    lengths.push(len);
    total += len;
  }
  const chunk = current.join('').trim();
  if (chunk) chunks.push(chunk);
  return chunks;
}

/** Open Notebook's chunk_text: short text stays whole; once split, chunks under the minimum go, unless that would leave none. */
export function chunkText(text: string, splitter: Splitter = defaults): string[] {
  if (!text.trim()) return [];
  if (splitter.length(text) <= splitter.size) return [text.trim()];
  const chunks = splitText(text, splitter).map(chunk => chunk.trim()).filter(Boolean);
  if (chunks.length < 2) return chunks;
  const kept = chunks.filter(chunk => splitter.length(chunk) >= MIN_CHUNK_TOKENS);
  return kept.length ? kept : chunks;
}

export interface PageSpan { ordinal: number; fromPage: number; toPage: number; text: string }

/** Pages join with a blank line, so a page break is a paragraph break to the splitter. sectionStarts: pages that open a section (an EPUB chapter); no chunk runs across one. */
export function chunkPages(pages: { page: number; text: string }[], size = CHUNK_TOKENS, overlap = OVERLAP_TOKENS, sectionStarts: number[] = []): PageSpan[] {
  const splitter: Splitter = { size, overlap, length: estimateTokens };
  const starts = new Set(sectionStarts);
  const sections: { page: number; text: string }[][] = [[]];
  for (const page of pages) {
    if (starts.has(page.page) && sections.at(-1)!.length) sections.push([]);
    if (page.text.trim()) sections.at(-1)!.push(page);
  }
  const spans: PageSpan[] = [];
  for (const section of sections) {
    if (!section.length) continue;
    const offsets: { at: number; page: number }[] = [];
    let text = '';
    for (const page of section) {
      if (text) text += '\n\n';
      offsets.push({ at: text.length, page: page.page });
      text += page.text;
    }
    const pageAt = (index: number) => {
      let page = offsets[0].page;
      for (const offset of offsets) if (offset.at <= index) page = offset.page; else break;
      return page;
    };
    let cursor = 0;
    for (const chunk of chunkText(text, splitter)) {
      const at = text.indexOf(chunk, cursor);
      const start = at < 0 ? cursor : at;
      spans.push({ ordinal: spans.length, fromPage: pageAt(start), toPage: pageAt(Math.max(start, start + chunk.length - 1)), text: chunk });
      if (at >= 0) cursor = at + 1;
    }
  }
  return spans;
}
