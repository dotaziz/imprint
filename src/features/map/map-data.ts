import { courseTint, UNSORTED_AREA_ID, type CourseTint, type LibraryView } from '../../../shared/library';
import { hashUnit } from '../../../shared/spacing';
import type { IdeaState, MapIdea as PracticeMapIdea, MapLink, PracticeMap } from '../../../shared/practice';
import { mapPath } from '../../app/routes';
import { timeZone } from '../practice/practice-api';

export type { IdeaState, MapLink };
export type MapIdeaWire = PracticeMapIdea;
export type MapIdea = MapIdeaWire & { nudge: { x: number; y: number } };

export type MapRoom = { id: string; title: string; tint?: CourseTint; due: number; floor: MapIdea[]; workspaces: { id: string; title: string; ideas: MapIdea[] }[] };
export type Period = 'all' | 'month' | 'week';

export async function loadMap(tag = ''): Promise<Required<PracticeMap>> {
  const response = await fetch('/api/practice/map?timeZone=' + encodeURIComponent(timeZone()) + (tag ? '&tag=' + encodeURIComponent(tag) : ''), { cache: 'no-store', signal: AbortSignal.timeout(30000) });
  const body = await response.json().catch(() => null) as Partial<PracticeMap> | null;
  if (!response.ok || !Array.isArray(body?.ideas)) throw new Error('Could not load the map. Try again.');
  return { ideas: body.ideas, links: Array.isArray(body.links) ? body.links : [] };
}

export const loadIdeas = async () => (await loadMap()).ideas;

/** The map earns its place once about ten ideas have been learned. */
export const mapThreshold = 10;

export function buildRooms(library: LibraryView, wire: MapIdeaWire[] | null): MapRoom[] {
  const documents = new Map(library.documents.map(document => [document.id, document]));
  const ideas: MapIdea[] = (wire ?? []).map(idea => ({
    ...idea, workspaceId: idea.workspaceId ?? (idea.documentId ? documents.get(idea.documentId)?.workspaceId : undefined),
    nudge: { x: hashUnit(idea.id, 'x') * 2 - 1, y: hashUnit(idea.id, 'y') * 2 - 1 },
  })).sort((a, b) => a.createdDay.localeCompare(b.createdDay) || a.id.localeCompare(b.id, 'en', { numeric: true }));
  const rooms: MapRoom[] = [...library.courses].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(area => {
    const own = ideas.filter(idea => idea.courseId === area.id);
    return {
      id: area.id, title: area.title, tint: courseTint(area), due: own.filter(idea => idea.state === 'due').length,
      floor: own.filter(idea => !idea.workspaceId),
      workspaces: library.workspaces.filter(workspace => workspace.areaId === area.id).sort((a, b) => a.order - b.order)
        .map(workspace => ({ id: workspace.id, title: workspace.title, ideas: own.filter(idea => idea.workspaceId === workspace.id) })),
    };
  });
  const unsorted = ideas.filter(idea => idea.courseId === UNSORTED_AREA_ID);
  if (unsorted.length) rooms.push({ id: UNSORTED_AREA_ID, title: 'Unsorted', due: unsorted.filter(idea => idea.state === 'due').length, floor: unsorted, workspaces: [] });
  return rooms;
}

export type MapScope = { areaId?: string; workspaceId?: string };

/** The map's outline of one workspace: the only place a workspace's outline is shown. */
export const mapOutlinePath = (workspaceId: string) => mapPath + '?view=outline&workspace=' + encodeURIComponent(workspaceId);

/** Narrows the rooms to one area, or to one workspace inside its area. */
export function scopeRooms(rooms: MapRoom[], { areaId, workspaceId }: MapScope): MapRoom[] {
  if (workspaceId) return rooms.flatMap(room => {
    const workspace = room.workspaces.find(item => item.id === workspaceId);
    return workspace ? [{ ...room, due: workspace.ideas.filter(idea => idea.state === 'due').length, floor: [], workspaces: [workspace] }] : [];
  });
  return areaId ? rooms.filter(room => room.id === areaId) : rooms;
}

function localDay(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

export function periodStart(period: Period, now = new Date()) {
  if (period === 'all') return '';
  if (period === 'month') return localDay(new Date(now.getFullYear(), now.getMonth(), 1));
  return localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7));
}

export const inPeriod = (idea: MapIdea, start: string) => !start || !idea.createdDay || idea.createdDay >= start;

export type Point = { x: number; y: number };

const CLEARANCE_PX = 13;
const BENDS = [0, 0.25, -0.25, 0.5, -0.5, 0.8, -0.8, 1.2, -1.2];

const along = (a: Point, c: Point, b: Point, t: number): Point => ({
  x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x,
  y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y,
});

/** A link bends around the dots between its ends: the gentlest curve that clears them, or the one that crosses fewest. */
export function routeLink(a: Point, b: Point, dots: Point[], bounds?: { width: number; height: number }): string {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (!length) return `M${a.x} ${a.y}`;
  const normal = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const others = dots.filter(dot => Math.hypot(dot.x - a.x, dot.y - a.y) > CLEARANCE_PX && Math.hypot(dot.x - b.x, dot.y - b.y) > CLEARANCE_PX);
  const steps = Math.max(8, Math.ceil(length / 6));
  let best = { hits: Infinity, control: mid };
  for (const bend of BENDS) {
    const control = { x: mid.x + normal.x * bend * length, y: mid.y + normal.y * bend * length };
    let hits = 0;
    if (bounds) for (let step = 1; step < steps; step++) {
      const point = along(a, control, b, step / steps);
      if (point.x < 0 || point.y < 0 || point.x > bounds.width || point.y > bounds.height) { hits = others.length + 1; break; }
    }
    for (const dot of others) {
      for (let step = 1; step < steps; step++) {
        const point = along(a, control, b, step / steps);
        if (Math.hypot(point.x - dot.x, point.y - dot.y) < CLEARANCE_PX) { hits++; break; }
      }
    }
    if (hits < best.hits) best = { hits, control };
    if (!hits) break;
  }
  return `M${a.x} ${a.y} Q${best.control.x} ${best.control.y} ${b.x} ${b.y}`;
}
