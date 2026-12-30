import type { Recording, TranscriptSegment } from '../shared/answers.js';

type Timed = { text: string; start: number; end: number };

/** Each word with a time, spread evenly over its segment. */
function timedWords(segments: TranscriptSegment[]): Timed[] {
  return segments.flatMap(({ start, end, text }) => {
    const words = text.split(/\s+/).filter(Boolean), step = (end - start) / Math.max(1, words.length);
    return words.map((word, i) => ({ text: word, start: start + i * step, end: start + (i + 1) * step }));
  });
}

/** Beyond this many comparisons the changed stretch is treated as one new wording. */
const MAX_COMPARISONS = 4_000_000;

/** For each new word, the old word it still is, or -1: the longest run of words both have in the same order. */
function keptWords(before: string[], after: string[]): number[] {
  const kept = new Array<number>(after.length).fill(-1);
  let head = 0, tail = 0;
  while (head < Math.min(before.length, after.length) && before[head] === after[head]) { kept[head] = head; head++; }
  while (tail < Math.min(before.length, after.length) - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) {
    tail++;
    kept[after.length - tail] = before.length - tail;
  }
  const rows = before.length - head - tail, columns = after.length - head - tail, width = columns + 1;
  if (!rows || !columns || rows * columns > MAX_COMPARISONS) return kept;
  const longest = new Uint16Array((rows + 1) * width);
  for (let r = rows - 1; r >= 0; r--) for (let c = columns - 1; c >= 0; c--)
    longest[r * width + c] = before[head + r] === after[head + c] ? longest[(r + 1) * width + c + 1] + 1 : Math.max(longest[(r + 1) * width + c], longest[r * width + c + 1]);
  for (let r = 0, c = 0; r < rows && c < columns;) {
    if (before[head + r] === after[head + c]) kept[head + c++] = head + r++;
    else if (longest[(r + 1) * width + c] >= longest[r * width + c + 1]) r++;
    else c++;
  }
  return kept;
}

/**
 * The learner's wording with the recording's times, so a mistake can still be pointed to by the second.
 * Words that stayed keep their own times; new ones share the time between the kept words around them.
 */
export function retime(segments: TranscriptSegment[], transcript: string, durationSeconds: number): TranscriptSegment[] {
  const before = timedWords(segments), after = transcript.split(/\s+/).filter(Boolean);
  const kept = keptWords(before.map(word => word.text), after);
  const words: Timed[] = [];
  for (let i = 0; i < after.length;) {
    if (kept[i] >= 0) { words.push(before[kept[i++]]); continue; }
    let next = i;
    while (next < after.length && kept[next] < 0) next++;
    const from = words.at(-1)?.end ?? before[0]?.start ?? 0;
    const to = Math.max(from, next < after.length ? before[kept[next]].start : before.at(-1)?.end ?? durationSeconds);
    const first = i, step = (to - from) / (next - first);
    for (; i < next; i++) words.push({ text: after[i], start: from + (i - first) * step, end: from + (i - first + 1) * step });
  }
  const result: TranscriptSegment[] = [];
  let open: Timed[] = [];
  words.forEach((word, i) => {
    open.push(word);
    if (i < words.length - 1 && (open.length < 3 || !/[.?!…]$/.test(word.text))) return;
    result.push({ start: open[0].start, end: Math.min(durationSeconds, word.end), text: open.map(w => w.text).join(' ') });
    open = [];
  });
  return result;
}

export function corrected(recording: Recording, transcript: string): Recording {
  if (transcript === recording.transcript) return recording;
  return { ...recording, transcript, segments: retime(recording.segments, transcript, recording.durationMs / 1000), original: recording.original ?? recording.transcript };
}
