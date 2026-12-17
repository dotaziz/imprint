import type { AgentNotification, AgentOffer, CheckIn, Presence, Pretest, TimeAsk } from '../../../shared/agent';
import { requestJson } from '../../lib/api';

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const post = <T,>(path: string, body: unknown) => requestJson<T>(path, { method: 'POST', body: JSON.stringify(body) }, { timeoutMs: 30000 });
const get = <T,>(path: string) => requestJson<T>(path, { cache: 'no-store' }, { timeoutMs: 30000 });

export const agentApi = {
  presence: (state: Presence) => fetch('/api/agent/presence', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state, timeZone: timeZone() }), keepalive: true }),
  current: () => get<{ checkIn: CheckIn | null; offers: AgentOffer[]; timeAsks: TimeAsk[] }>('/api/agent'),
  notifications: () => get<AgentNotification[]>('/api/agent/notifications'),
  claim: (id: string) => post<{ claimed: boolean }>('/api/agent/notifications/' + encodeURIComponent(id) + '/claim', {}),
  startPretest: (workspaceId: string) => post<Pretest | null>('/api/agent/pretests', { workspaceId, timeZone: timeZone() }),
  pretests: (workspaceId: string) => get<Pretest[]>('/api/agent/pretests?workspaceId=' + encodeURIComponent(workspaceId)),
  skipPretest: (id: string) => post<Pretest>('/api/agent/pretests/' + encodeURIComponent(id) + '/skip', {}),
};

/** The desktop app shows check-ins from its own process, so its window never shows them twice. */
export const inDesktopApp = () => typeof navigator !== 'undefined' && /\bElectron\//.test(navigator.userAgent);
