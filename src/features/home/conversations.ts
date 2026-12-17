import type { LearningView, MainMessage } from '../../../shared/learning';

/** When a message entered the conversation: a proactive note counts from its delivery. */
export const shownAt = (message: MainMessage) => message.deliveredAt ?? message.createdAt;

/** The home messages of one conversation: past ones end at the break with their id; the current one starts at the last break. */
export function conversationRange(data: LearningView, conversationId?: string) {
  const breaks = data.conversations ?? [];
  const index = conversationId ? breaks.findIndex(item => item.id === conversationId) : -1;
  return index >= 0 ? { from: breaks[index - 1]?.at ?? '', to: breaks[index].at, past: true } : { from: breaks.at(-1)?.at ?? '', to: undefined, past: false };
}

/** The past conversation holding this message, if it is not in the current one. */
export function conversationOf(data: LearningView, messageId: string) {
  const message = data.messages.find(item => item.id === messageId);
  if (!message || message.workspaceId) return undefined;
  return (data.conversations ?? []).find(item => shownAt(message) < item.at)?.id;
}
