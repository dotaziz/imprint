import type { BlockResult } from '../../../shared/blocks';
import type { AttemptKind, AttemptView, Confidence, FreeRecall, Grade, PracticeOverview, PublicItem, ReviewIdeas, SessionPlan, SessionView, UndecidedCard, WeeklyEntry } from '../../../shared/practice';
import type { LibraryView } from '../../../shared/library';
import { requestJson } from '../../lib/api';

export type Plan = SessionView;
export type AttemptBody = {
  id: string; itemId: string; sessionId?: string; kind: AttemptKind; confidence: Confidence; prompt?: string; retryOf?: string;
  answerText?: string; heard?: string; images?: string[]; earlierPages?: string[]; recordingIds?: string[]; hintUsed: boolean; clueLevel?: number; durationMs: number; timeZone: string; block?: BlockResult;
};
export type Clue = { level: number; text: string };
export type FreeRecallBody = { id: string; markId?: string; courseId: string; minimumMinutes: 0 | 10; answerText?: string; heard?: string; images?: string[] };
/** typed: only when typed answers are on; heard: what the learner said. */
export type WrittenAnswer = { typed?: string; heard?: string; images?: string[] };

export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const zone = () => 'timeZone=' + encodeURIComponent(timeZone());

function call<T>(path: string, body: unknown, method = 'POST') {
  return requestJson<T>('/api/practice' + path, { method, body: JSON.stringify(body) },
    { timeoutMs: 60000, fallbackError: 'Could not reach practice. Try again.' });
}
const get = <T,>(path: string) => requestJson<T>('/api/practice' + path, { cache: 'no-store' }, { timeoutMs: 60000, fallbackError: 'Could not load practice. Try again.' });

export const practiceApi = {
  overview: () => get<PracticeOverview>('/?' + zone()),
  ideas: () => get<ReviewIdeas>('/ideas?' + zone()),
  createSession: (body: { id: string; courseId?: string; tag?: string; conceptIds?: string[]; kind: SessionPlan['kind'] }) => call<Plan>('/sessions', { ...body, timeZone: timeZone() }),
  markSession: (markId: string) => get<Plan | { status?: string }>('/marks/' + encodeURIComponent(markId) + '/session?' + zone()),
  submitAttempt: (body: AttemptBody) => call<AttemptView>('/attempts', body),
  attempts: (ids: string[]) => get<AttemptView[]>('/attempts?ids=' + ids.map(encodeURIComponent).join(',')),
  retryAttempt: (id: string) => call<AttemptView>('/attempts/' + encodeURIComponent(id) + '/retry', {}),
  retryQuestion: (id: string) => call<{ item: PublicItem | null }>('/attempts/' + encodeURIComponent(id) + '/retry-question', {}),
  clue: (itemId: string, level: number, sessionId?: string) => call<{ clue: Clue | null }>('/items/' + encodeURIComponent(itemId) + '/clue', { level, ...(sessionId ? { sessionId } : {}) }),
  sendPages: (id: string, body: { images?: string[]; recordingIds?: string[] }) => call<AttemptView>('/attempts/' + encodeURIComponent(id) + '/pages', body),
  sayBack: (id: string, body: { answerText?: string; heard?: string; images?: string[]; recordingIds?: string[] }) => call<AttemptView>('/attempts/' + encodeURIComponent(id) + '/say-back', body),
  effort: (sessionId: string) => get<{ line: string | null }>('/sessions/' + encodeURIComponent(sessionId) + '/effort'),
  disagree: (id: string, argument: string) => call<AttemptView>('/attempts/' + encodeURIComponent(id) + '/disagree', { argument }),
  dispute: (id: string, body: { argument?: string; heard?: string; images?: string[]; recordingIds?: string[] }) => call<AttemptView>('/attempts/' + encodeURIComponent(id) + '/dispute', body),
  endDispute: (id: string) => call<AttemptView>('/attempts/' + encodeURIComponent(id) + '/dispute/end', {}),
  undecided: (courseId?: string) => get<UndecidedCard[]>('/undecided' + (courseId ? '?courseId=' + encodeURIComponent(courseId) : '')),
  override: (id: string, grade: Grade, reason: string) => call<AttemptView>('/attempts/' + encodeURIComponent(id) + '/override', { grade, reason }),
  patchItem: (id: string, body: { prompt?: string; reference?: string }) => call<unknown>('/items/' + encodeURIComponent(id), body, 'PATCH'),
  regenerateItem: (id: string, complaint: string) => call<unknown>('/items/' + encodeURIComponent(id) + '/regenerate', { complaint }),
  suspend: (conceptId: string) => call<unknown>('/concepts/' + encodeURIComponent(conceptId) + '/suspend', { reason: 'bad_question' }),
  resume: (conceptId: string) => call<unknown>('/concepts/' + encodeURIComponent(conceptId) + '/resume', {}),
  freeRecall: (body: FreeRecallBody) => call<FreeRecall>('/free-recall', body),
  getFreeRecall: (id: string) => get<FreeRecall>('/free-recall/' + encodeURIComponent(id)),
  weekly: (courseId: string) => get<WeeklyEntry>('/weekly/' + encodeURIComponent(courseId) + '?' + zone()),
  paragraph: (courseId: string, { typed, heard, images }: WrittenAnswer) => call<WeeklyEntry>('/weekly/' + encodeURIComponent(courseId) + '/paragraph',
    { ...(typed ? { answer: typed } : {}), ...(heard ? { heard } : {}), ...(images?.length ? { images } : {}), timeZone: timeZone() }),
  sheet: (courseId: string, { typed, heard, images }: WrittenAnswer) => call<WeeklyEntry>('/weekly/' + encodeURIComponent(courseId) + '/sheet',
    { ...(typed ? { text: typed } : {}), ...(heard ? { heard } : {}), ...(images?.length ? { images } : {}), timeZone: timeZone() }),
  skipMark: (markId: string) => requestJson<unknown>('/api/library/marks/' + encodeURIComponent(markId) + '/skip', { method: 'POST', body: '{}' }, { timeoutMs: 60000 }),
  retryMark: (markId: string) => requestJson<unknown>('/api/library/marks/' + encodeURIComponent(markId) + '/retry', { method: 'POST', body: '{}' }, { timeoutMs: 60000 }),
  library: () => requestJson<LibraryView>('/api/library', { cache: 'no-store' }, { timeoutMs: 60000 }),
};

export const isPlan = (value: unknown): value is Plan => !!value && typeof value === 'object' && Array.isArray((value as Plan).items);
