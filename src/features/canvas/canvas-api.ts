import type { CanvasView } from '../../../shared/canvas';
import { requestJson } from '../../lib/api';
import { timeZone } from '../practice/practice-api';
import type { CanvasDoc } from './model';

export class StaleCanvas extends Error {
  constructor(public current: CanvasView) { super('The canvas changed elsewhere.'); }
}

const route = (workspaceId: string) => '/api/canvas/' + encodeURIComponent(workspaceId);
const zone = () => '?timeZone=' + encodeURIComponent(timeZone());

export const canvasApi = {
  load: (workspaceId: string, signal?: AbortSignal) => requestJson<CanvasView>(route(workspaceId) + zone(), { cache: 'no-store', signal }),
  async save(workspaceId: string, revision: number, doc: CanvasDoc): Promise<CanvasView> {
    const response = await fetch(route(workspaceId) + zone(), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, ...doc }) });
    const data = await response.json().catch(() => ({})) as CanvasView & { error?: string; canvas?: CanvasView };
    if (response.status === 409 && data.canvas) throw new StaleCanvas(data.canvas);
    if (!response.ok) throw new Error(data.error || 'The canvas could not be saved. Try again.');
    return data;
  },
  photo: (workspaceId: string, image: string) => requestJson<{ snapshotId: string }>(route(workspaceId) + '/photo', { method: 'POST', body: JSON.stringify({ image }) }),
};
