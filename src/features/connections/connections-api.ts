import type { Connection, ConnectionPrompt, ConnectionView, IdeaRef, IdeaSummary } from '../../../shared/learnings';
import { timeZone } from '../practice/practice-api';
import { requestJson } from '../../lib/api';

export type PromptWithConnection = ConnectionPrompt & { connection: Connection };
/** An idea to connect from or to (Connect.tsx). */
export type Idea = { ref: IdeaRef; title: string };

const base = '/api/connections';
const id = encodeURIComponent;
const post = <T>(path: string, body?: unknown) => requestJson<T>(base + path, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) });

export function ideaKey(ref: IdeaRef) {
  switch (ref.kind) {
    case 'passage': return `passage:${ref.documentId}:${ref.page}:${ref.quote}`;
    case 'point': return `point:${ref.learningId}:${ref.id}`;
    case 'annotation': return `annotation:${ref.documentId}:${ref.id}`;
    case 'thread': return `thread:${ref.documentId}:${ref.id}`;
    default: return ref.kind + ':' + ref.id;
  }
}

export const connectionsApi = {
  list: (kind: IdeaRef['kind'], ideaId: string) =>
    requestJson<ConnectionView[]>(`${base}?ideaKind=${id(kind)}&ideaId=${id(ideaId)}&timeZone=${id(timeZone())}`, { cache: 'no-store' }),
  ideas: (q: string, signal?: AbortSignal) => requestJson<IdeaSummary[]>(`${base}/ideas?q=${id(q)}&limit=20`, { signal }),
  create: (a: IdeaRef, b: IdeaRef) => post<Connection & { prompt: ConnectionPrompt }>('', { id: crypto.randomUUID(), a, b }),
  remove: (connectionId: string) => requestJson<{ ok: true }>(`${base}/${id(connectionId)}`, { method: 'DELETE' }),
  accept: (connectionId: string) => post<Connection>(`/${id(connectionId)}/accept`),
  dismiss: (connectionId: string) => post<Connection>(`/${id(connectionId)}/dismiss`),
  prompt: (promptId: string) => requestJson<PromptWithConnection>(`${base}/prompts/${id(promptId)}`, { cache: 'no-store' }),
  answer: (promptId: string, answer: { answerText?: string; images?: string[] }) => post<PromptWithConnection>(`/prompts/${id(promptId)}/answer`, answer),
  reveal: (promptId: string) => post<PromptWithConnection>(`/prompts/${id(promptId)}/reveal`),
};
