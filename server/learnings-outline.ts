import { z } from 'zod';
import type { OutlineNode } from '../shared/canvas.js';
import { UNSORTED_AREA_ID, type LibraryDocument } from '../shared/library.js';
import type { Learning } from '../shared/learnings.js';
import { isDue, localDay } from '../shared/spacing.js';
import type { LibraryStore } from './library-contracts.js';
import { RouteError } from './library-routes.js';

const timeZone = z.string().min(1).max(100).refine(tz => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown time zone.');
const outlineQuery = z.object({ workspaceId: z.string().min(1).max(100).optional(), courseId: z.string().min(1).max(100).optional(), timeZone }).strict();

type Reveal = 'shown' | NonNullable<OutlineNode['hidden']>;

/** A learning shows its words only once it has been asked about and is not due again. */
export function learningReveal(store: Pick<LibraryStore, 'readConcepts' | 'readAttempts'>, learnings: Learning[], today: string): Map<string, Reveal> {
  const asked = new Set(store.readAttempts({}).map(attempt => attempt.conceptId));
  const concepts = store.readConcepts();
  return new Map(learnings.map(learning => {
    const own = concepts.filter(concept => concept.learningId === learning.id);
    return [learning.id, !own.some(concept => asked.has(concept.id)) ? 'unasked'
      : own.some(concept => concept.status === 'active' && isDue(concept.schedule, today)) ? 'due' : 'shown'];
  }));
}

/** Area → workspace → document → learning → point. A learning is labelled only once it has been asked about and is not due; until then it keeps its shape, never its words. */
export function buildOutline(store: Pick<LibraryStore, 'readLibrary' | 'readWorkspaces' | 'readLearnings' | 'readConcepts' | 'readAttempts'>, raw: unknown, now = new Date()): OutlineNode[] {
  const query = outlineQuery.parse(raw);
  const today = localDay(now.toISOString(), query.timeZone);
  const { courses, documents } = store.readLibrary();
  const workspaces = store.readWorkspaces();
  if (query.workspaceId && !workspaces.some(workspace => workspace.id === query.workspaceId)) throw new RouteError(404, 'Workspace not found.');
  if (query.courseId && query.courseId !== UNSORTED_AREA_ID && !courses.some(course => course.id === query.courseId)) throw new RouteError(404, 'Area not found.');

  const learnings = store.readLearnings();
  const reveal = learningReveal(store, learnings, today);
  const learningsOf = new Map<string, Learning[]>();
  for (const learning of learnings) {
    if (!learning.points.length && learning.status !== 'ready') continue;
    learningsOf.set(learning.documentId, [...learningsOf.get(learning.documentId) ?? [], learning]);
  }

  const pruned = (nodes: (OutlineNode | null)[]) => nodes.filter((node): node is OutlineNode => node !== null);
  const learningNode = (learning: Learning): OutlineNode => {
    const state = reveal.get(learning.id) ?? 'unasked';
    if (state !== 'shown') return { id: 'learning:' + learning.id, kind: 'learning', hidden: state,
      children: learning.points.map(point => ({ id: `point:${learning.id}:${point.id}`, kind: 'point', hidden: state, children: [] })) };
    return { id: 'learning:' + learning.id, kind: 'learning', label: learning.title, learningId: learning.id, documentId: learning.documentId, page: learning.fromPage,
      children: learning.points.map(point => ({ id: `point:${learning.id}:${point.id}`, kind: 'point', label: point.text, learningId: learning.id, documentId: learning.documentId, page: point.page, children: [] })) };
  };
  const documentNode = (document: LibraryDocument): OutlineNode | null => {
    const own = [...learningsOf.get(document.id) ?? []].sort((a, b) => a.fromPage - b.fromPage || a.number - b.number);
    return own.length ? { id: 'document:' + document.id, kind: 'document', label: document.title, documentId: document.id, children: own.map(learningNode) } : null;
  };
  const branch = (node: Omit<OutlineNode, 'children'>, children: (OutlineNode | null)[]): OutlineNode | null => {
    const kept = pruned(children);
    return kept.length ? { ...node, children: kept } : null;
  };
  const workspaceNode = (workspace: (typeof workspaces)[number]) =>
    branch({ id: 'workspace:' + workspace.id, kind: 'workspace', label: workspace.title }, documents.filter(document => document.workspaceId === workspace.id).map(documentNode));

  if (query.workspaceId) return pruned([workspaceNode(workspaces.find(workspace => workspace.id === query.workspaceId)!)]);
  const areas = [
    ...courses.map(course => branch({ id: 'area:' + course.id, kind: 'area', label: course.title }, [
      ...workspaces.filter(workspace => workspace.areaId === course.id).map(workspaceNode),
      ...documents.filter(document => document.courseId === course.id && !document.workspaceId).map(documentNode),
    ])),
    branch({ id: 'area:' + UNSORTED_AREA_ID, kind: 'area', label: 'Unsorted' }, documents.filter(document => !document.courseId).map(documentNode)),
  ];
  return pruned(query.courseId ? areas.filter(area => area?.id === 'area:' + query.courseId) : areas);
}
