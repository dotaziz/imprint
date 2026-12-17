import type { Delivery, DevicesStatus, NotesFolderStatus, PairingOffer, WaitingAnswer } from '../../../shared/devices';
import { api, post, requestJson } from '../../lib/api';

export const devicesApi = {
  status: () => api<DevicesStatus>('/api/devices'),
  pair: () => post<PairingOffer>('/api/devices/pairing', {}),
  cancelPairing: () => api<DevicesStatus>('/api/devices/pairing', { method: 'DELETE' }),
  revoke: (id: string) => api<DevicesStatus>('/api/devices/phones/' + id, { method: 'DELETE' }),
  notesFolder: (path: string | null) => post<NotesFolderStatus>('/api/devices/notes-folder', { path }, 'PUT'),
  collect: (target: WaitingAnswer, signal?: AbortSignal) => requestJson<{ deliveries: Delivery[] }>('/api/devices/inbox?' + new URLSearchParams(
    Object.entries(target).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])), { signal }, { timeoutMs: 10000 }),
  release: (key: string) => fetch('/api/devices/inbox?' + new URLSearchParams({ key }), { method: 'DELETE', keepalive: true }),
};
