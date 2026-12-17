import { z } from 'zod';
import type { CanvasIdea, CanvasLink, CanvasView, WorkspaceCanvas } from '../shared/canvas.js';
import type { IdeaRef } from '../shared/learnings.js';
import { localDay } from '../shared/spacing.js';
import type { LibraryStore } from './library-contracts.js';
import { ideaRefSchema, refKey, type ConnectionsService } from './connections-service.js';
import type { CanvasStore } from './canvas-store.js';

export class CanvasError extends Error { constructor(public status: number, message: string, public current?: CanvasView) { super(message); } }

type Library = Pick<LibraryStore, 'readWorkspaces' | 'readConcepts' | 'readSnapshot' | 'update'>;
type Connections = Pick<ConnectionsService, 'among'>;

const id = z.string().trim().min(1).max(80);
const coordinate = z.number().finite().min(-1_000_000).max(1_000_000);
const size = z.number().finite().min(20).max(10_000);
const cardSchema = z.object({ text: z.string().trim().min(1).max(200).optional(), snapshotId: z.uuid().optional() }).strict()
  .refine(card => !card.text !== !card.snapshotId, 'A card holds a label or a photo.');
const nodeSchema = z.object({ id, x: coordinate, y: coordinate, width: size.optional(), height: size.optional(), ref: ideaRefSchema.optional(), card: cardSchema.optional(), groupId: id.optional() }).strict()
  .refine(node => !node.ref !== !node.card, 'A node holds an idea or a card.');
const groupSchema = z.object({ id, title: z.string().trim().max(80), x: coordinate, y: coordinate, width: size, height: size }).strict();
const edgeSchema = z.object({ id, from: id, to: id, connectionId: z.uuid().optional() }).strict();
const putSchema = z.object({ revision: z.number().int().min(0), nodes: z.array(nodeSchema).max(400), groups: z.array(groupSchema).max(80), edges: z.array(edgeSchema).max(800) }).strict();
const photoSchema = z.object({ image: z.string().regex(/^data:image\/(jpeg|png|webp);base64,/).max(7_000_000) }).strict();
const validZone = (zone: string) => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } };
const zoneSchema = z.object({ timeZone: z.string().min(1).max(100).refine(validZone).optional() }).strict();

const unique = (ids: string[]) => new Set(ids).size === ids.length;

/** The workspace canvas: positions are the learner's; arrows between ideas are the shared connections, shown from the connection set. */
export class CanvasService {
  constructor(private readonly store: CanvasStore, private readonly library: Library, private readonly connections: Connections) {}

  get(workspaceId: string, query: unknown): CanvasView {
    const { timeZone } = zoneSchema.parse(query);
    this.requireWorkspace(workspaceId);
    return this.view(this.current(workspaceId), timeZone);
  }

  put(workspaceId: string, query: unknown, raw: unknown): CanvasView {
    const { timeZone } = zoneSchema.parse(query);
    this.requireWorkspace(workspaceId);
    const request = putSchema.parse(raw);
    this.check(request);
    const current = this.current(workspaceId);
    const next: WorkspaceCanvas = { workspaceId, nodes: request.nodes, groups: request.groups, edges: request.edges, revision: request.revision + 1, updatedAt: new Date().toISOString() };
    if (request.revision !== current.revision || !this.store.put(next, request.revision))
      throw new CanvasError(409, 'The canvas changed elsewhere.', this.view(this.current(workspaceId), timeZone));
    return this.view(next, timeZone);
  }

  photo(workspaceId: string, raw: unknown): { snapshotId: string } {
    this.requireWorkspace(workspaceId);
    const { image } = photoSchema.parse(raw);
    try { return { snapshotId: this.library.update(tx => tx.saveSnapshot(image)) }; }
    catch (error) { throw new CanvasError(400, error instanceof Error ? error.message : 'That photo could not be saved.'); }
  }

  private current(workspaceId: string): WorkspaceCanvas {
    return this.store.canvas(workspaceId) ?? { workspaceId, nodes: [], groups: [], edges: [], revision: 0, updatedAt: new Date(0).toISOString() };
  }

  private requireWorkspace(workspaceId: string) {
    if (!this.library.readWorkspaces().some(workspace => workspace.id === workspaceId)) throw new CanvasError(404, 'Workspace not found.');
  }

  private check({ nodes, groups, edges }: z.infer<typeof putSchema>) {
    const invalid = (message: string) => new CanvasError(400, message);
    if (!unique(nodes.map(n => n.id)) || !unique(groups.map(g => g.id)) || !unique(edges.map(e => e.id))) throw invalid('Each item on the canvas needs its own ID.');
    if (!unique(nodes.flatMap(n => n.ref ? [refKey(n.ref)] : []))) throw invalid('An idea can be on the canvas once.');
    const groupIds = new Set(groups.map(g => g.id));
    if (nodes.some(n => n.groupId && !groupIds.has(n.groupId))) throw invalid('A card is in a group that is not on the canvas.');
    const byId = new Map(nodes.map(n => [n.id, n]));
    for (const edge of edges) {
      const from = byId.get(edge.from), to = byId.get(edge.to);
      if (!from || !to || from === to) throw invalid('An arrow needs two cards on the canvas.');
      if (edge.connectionId && (!from.ref || !to.ref)) throw invalid('Only arrows between ideas are connections.');
    }
    for (const node of nodes) if (node.card?.snapshotId && !this.library.readSnapshot(node.card.snapshotId)) throw invalid('A photo on the canvas is missing.');
  }

  private view(canvas: WorkspaceCanvas, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): CanvasView {
    const placed = canvas.nodes.flatMap(node => node.ref ? [{ node, ref: node.ref, key: refKey(node.ref) }] : []);
    const { ideas: summaries, connections } = this.connections.among(placed.map(p => p.ref));
    const due = this.library.readConcepts({ status: 'active', dueOnOrBefore: localDay(new Date().toISOString(), timeZone) });
    const dueConcepts = new Set(due.map(c => c.id)), dueLearnings = new Set(due.flatMap(c => c.learningId ? [c.learningId] : []));
    const isDue = (ref: IdeaRef) => ref.kind === 'concept' ? dueConcepts.has(ref.id)
      : ref.kind === 'learning' ? dueLearnings.has(ref.id)
      : ref.kind === 'point' ? dueLearnings.has(ref.learningId) : false;
    const ideas: Record<string, CanvasIdea> = {};
    const nodeOf = new Map<string, { id: string; due: boolean }>();
    for (const { node, ref, key } of placed) {
      const summary = summaries.get(key);
      if (!summary) continue;
      const hidden = isDue(ref);
      const { title, ...rest } = summary;
      ideas[node.id] = hidden ? { ...rest, due: true } : { ...rest, title };
      nodeOf.set(key, { id: node.id, due: hidden });
    }
    const links: CanvasLink[] = connections.flatMap(connection => {
      const a = nodeOf.get(refKey(connection.a)), b = nodeOf.get(refKey(connection.b));
      if (!a || !b) return [];
      return [{ connectionId: connection.id, from: a.id, to: b.id, status: connection.status === 'confirmed' ? 'confirmed' as const : 'suggested' as const,
        ...(connection.note && !a.due && !b.due ? { note: connection.note } : {}) }];
    });
    const linked = new Set(links.map(link => link.connectionId));
    return { ...canvas, edges: canvas.edges.filter(edge => !edge.connectionId || linked.has(edge.connectionId)), ideas, links };
  }
}
