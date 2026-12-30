import type { AgentOffer, TimeAsk } from '../../../shared/agent';
import type { LibraryView } from '../../../shared/library';
import type { MindMap } from '../../../shared/mindmaps';
import type { PromptWithConnection } from '../connections/connections-api';
import { promptOpen } from '../connections/connection-prompts.store';

const limit = 3;

/** What is pinned above the home conversation: at most three things that need the learner. */
export function waitingItems(data: LibraryView | null, prompts: Record<string, PromptWithConnection> = {}, sketches: MindMap[] = [], offers: AgentOffer[] = [], timeAsks: TimeAsk[] = []) {
  const proposals = (data?.proposals ?? []).filter(proposal => proposal.status === 'proposed').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const due = (data?.courses ?? []).filter(course => !course.paused && course.dueCount > 0).sort((a, b) => b.dueCount - a.dueCount);
  const asks = timeAsks.filter(ask => data?.workspaces.some(workspace => workspace.id === ask.workspaceId));
  return [
    ...offers.filter(offer => offer.kind === 'recall').map(offer => ({ kind: 'offer' as const, offer })),
    ...due.slice(0, 1).map(course => ({ kind: 'due' as const, course })),
    // One at a time: a new library would otherwise fill Home with the same question.
    ...asks.slice(0, 1).map(ask => ({ kind: 'time' as const, ask })),
    ...offers.filter(offer => offer.kind === 'weekly').map(offer => ({ kind: 'offer' as const, offer })),
    ...sketches.map(sketch => ({ kind: 'sketch' as const, sketch })),
    ...proposals.map(proposal => ({ kind: 'organize' as const, proposal })),
    ...Object.values(prompts).filter(promptOpen).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(prompt => ({ kind: 'prompt' as const, prompt })),
    ...due.slice(1).map(course => ({ kind: 'due' as const, course })),
  ].slice(0, limit);
}
export type WaitingItem = ReturnType<typeof waitingItems>[number];
