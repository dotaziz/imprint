import type { Edge, Node } from '@xyflow/react';
import type { CanvasCard, CanvasEdge, CanvasGroup, CanvasLink, CanvasNode, WorkspaceCanvas } from '../../../shared/canvas';
import type { IdeaRef } from '../../../shared/learnings';
import { ideaKey } from '../connections/connections-api';

export type IdeaNode = Node<{ ref: IdeaRef }, 'idea'>;
export type CardNode = Node<{ card: CanvasCard; editing?: boolean }, 'card'>;
export type GroupNode = Node<{ title: string; editing?: boolean }, 'group'>;
export type FlowNode = IdeaNode | CardNode | GroupNode;
export type FlowEdge = Edge<{ link?: CanvasLink }>;
export type CanvasDoc = Pick<WorkspaceCanvas, 'nodes' | 'groups' | 'edges'>;

export const emptyDoc: CanvasDoc = { nodes: [], groups: [], edges: [] };
const round = (value: number) => Math.round(value);

/** Groups come first so React Flow sees each parent before its children; children sit relative to their group. */
export function toFlow(doc: CanvasDoc): FlowNode[] {
  const groups = new Map(doc.groups.map(group => [group.id, group]));
  return [
    ...doc.groups.map((group): GroupNode => ({ id: group.id, type: 'group', position: { x: group.x, y: group.y }, width: group.width, height: group.height,
      data: { title: group.title }, zIndex: -1 })),
    ...doc.nodes.map((node): FlowNode => {
      const group = node.groupId ? groups.get(node.groupId) : undefined;
      const base = { id: node.id, position: group ? { x: node.x - group.x, y: node.y - group.y } : { x: node.x, y: node.y },
        ...(group ? { parentId: group.id } : {}), ...(node.width ? { width: node.width } : {}), ...(node.height ? { height: node.height } : {}) };
      return node.ref ? { ...base, type: 'idea', data: { ref: node.ref } } : { ...base, type: 'card', data: { card: node.card ?? {} } };
    }),
  ];
}

export function linkEdge(link: CanvasLink): FlowEdge {
  return { id: 'link:' + link.connectionId, source: link.from, target: link.to, type: 'floating', ariaLabel: 'Connection', deletable: false, data: { link } };
}

export function plainEdge(edge: CanvasEdge): FlowEdge {
  return { id: edge.id, source: edge.from, target: edge.to, type: 'floating', ariaLabel: 'Arrow' };
}

/** The saved shape: absolute positions, whole pixels, and only finished cards (an empty card is still being written). */
export function toDoc(nodes: FlowNode[], edges: FlowEdge[]): CanvasDoc {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const groups: CanvasGroup[] = nodes.filter((node): node is GroupNode => node.type === 'group').map(group => ({
    id: group.id, title: group.data.title.trim(), x: round(group.position.x), y: round(group.position.y),
    width: round(group.width ?? group.measured?.width ?? 320), height: round(group.height ?? group.measured?.height ?? 220) }));
  const kept: CanvasNode[] = [];
  for (const node of nodes) {
    if (node.type === 'group') continue;
    if (node.type === 'card' && !node.data.card.snapshotId && !node.data.card.text?.trim()) continue;
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    const x = round(node.position.x + (parent?.position.x ?? 0)), y = round(node.position.y + (parent?.position.y ?? 0));
    kept.push({ id: node.id, x, y, ...(node.width ? { width: round(node.width) } : {}), ...(node.height ? { height: round(node.height) } : {}),
      ...(node.type === 'idea' ? { ref: node.data.ref } : { card: node.data.card.snapshotId ? { snapshotId: node.data.card.snapshotId } : { text: node.data.card.text!.trim() } }),
      ...(parent ? { groupId: parent.id } : {}) });
  }
  const ids = new Set(kept.map(node => node.id));
  return { nodes: kept, groups, edges: edges.filter(edge => !edge.data?.link && ids.has(edge.source) && ids.has(edge.target))
    .map(edge => ({ id: edge.id, from: edge.source, to: edge.target })) };
}

type Identified = { id: string };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function merge<T extends Identified>(base: T[], local: T[], server: T[]): T[] {
  const before = new Map(base.map(item => [item.id, item]));
  const now = new Set(local.map(item => item.id));
  const result = new Map(server.map(item => [item.id, item]));
  for (const id of before.keys()) if (!now.has(id)) result.delete(id);
  for (const item of local) {
    const previous = before.get(item.id);
    if (!previous || !same(previous, item)) result.set(item.id, item);
  }
  return [...result.values()];
}

/** Replays what changed here since `base` onto the canvas saved elsewhere; this side wins where both changed the same item. */
export function rebase(base: CanvasDoc, local: CanvasDoc, server: CanvasDoc): CanvasDoc {
  const groups = merge(base.groups, local.groups, server.groups);
  const groupIds = new Set(groups.map(group => group.id));
  const placed = new Set<string>();
  const nodes = merge(base.nodes, local.nodes, server.nodes).filter(node => {
    if (!node.ref) return true;
    const key = ideaKey(node.ref);
    if (placed.has(key)) return false;
    placed.add(key);
    return true;
  }).map(node => {
    if (!node.groupId || groupIds.has(node.groupId)) return node;
    const { groupId: _gone, ...rest } = node;
    return rest;
  });
  const nodeIds = new Set(nodes.map(node => node.id));
  return { nodes, groups, edges: merge(base.edges, local.edges, server.edges).filter(edge => nodeIds.has(edge.from) && nodeIds.has(edge.to)) };
}

export const docOf = ({ nodes, groups, edges }: CanvasDoc): CanvasDoc => ({ nodes, groups, edges });

type Box = { x: number; y: number; width: number; height: number };
const GROUP_PAD = 24, GROUP_TITLE = 48;

/** The group that wraps these boxes with room for its title, or undefined when there is nothing to wrap. */
export function groupFrame(boxes: Box[]): Box | undefined {
  if (!boxes.length) return undefined;
  const left = Math.min(...boxes.map(box => box.x)), top = Math.min(...boxes.map(box => box.y));
  const right = Math.max(...boxes.map(box => box.x + box.width)), bottom = Math.max(...boxes.map(box => box.y + box.height));
  return { x: round(left - GROUP_PAD), y: round(top - GROUP_TITLE), width: round(right - left + 2 * GROUP_PAD), height: round(bottom - top + GROUP_TITLE + GROUP_PAD) };
}
