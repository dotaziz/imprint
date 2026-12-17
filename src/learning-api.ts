import type { MainChatRequest } from '../shared/learning';
import { requestJson } from './lib/api';

export async function learningApi<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
  return requestJson<T>('/api/learning' + path, body === undefined ? undefined : {
    method, body: JSON.stringify(body),
  }, { fallbackError: 'Could not save this change. Try again.' });
}
export function learningError(error: unknown) { return error instanceof Error ? error.message : 'Request failed. Try again.'; }
export type PendingMainMessage = { request: MainChatRequest; createdAt: string; status: 'sending' | 'failed'; error?: string };
