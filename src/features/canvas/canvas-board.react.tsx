/*
 * The canvas's React island (MIGRATION.md section 11): React Flow and its custom nodes, mounted by canvas-board.component.ts.
 * Nothing here imports Angular code or src/components; buttons and alerts are plain elements with the primitives' classes,
 * and navigation, photo reading, the idea tray and the relate dialog are reached through props.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import {
  Background, BackgroundVariant, BaseEdge, ConnectionLineType, ConnectionMode, Controls, EdgeLabelRenderer, getStraightPath, Handle, MarkerType, NodeResizer,
  NodeToolbar, Panel, Position, ReactFlow, ReactFlowProvider, useInternalNode, useReactFlow,
  type Connection, type EdgeProps, type InternalNode, type NodeChangeset, type NodeProps, type OnBeforeDelete, type XYPosition,
} from '@xyflow/react';
import { ArrowUpRight, Camera, Frame, Lightbulb, Pencil, StickyNote, Trash2, X } from 'lucide-react';
import type { CanvasIdea } from '../../../shared/canvas';
import type { ConnectionPrompt } from '../../../shared/learnings';
import { courseTint, type CourseTint, type LibraryView } from '../../../shared/library';
import { practicePath, workspacePath } from '../../app/routes';
import { errorText } from '../../lib/api';
import { connectionsApi, ideaKey } from '../connections/connections-api';
import { learningParam } from '../learnings/learnings';
import { resourcePath } from '../library/paths';
import { canvasApi } from './canvas-api';
import { useCanvas } from './canvas-state.react';
import { ideaMime, type TrayIdea } from './idea-tray';
import { groupFrame, linkEdge, plainEdge, type CardNode, type FlowEdge, type FlowNode, type GroupNode, type IdeaNode } from './model';

/** What the Angular host can ask of the board. */
export interface CanvasBoardHandle {
  addIdea(idea: TrayIdea): void;
  refresh(): Promise<void>;
}

export interface CanvasBoardProps {
  workspaceId: string;
  library: LibraryView | null;
  trayOpen: boolean;
  toggleTray(): void;
  /** In-app href for a path (keeps the onboarding preview query), and navigation to it. */
  href(path: string): string;
  navigate(path: string): void;
  readPhoto(file: File): Promise<string>;
  /** Ideas already on the board, by idea key, for the tray to mark. */
  placedChange(placed: Map<string, string>): void;
  /** A new connection between two ideas asks how they relate. */
  prompt(prompt: ConnectionPrompt): void;
  ready(handle: CanvasBoardHandle | null): void;
}

type Shown = { idea?: CanvasIdea; tint?: CourseTint; href?: string };
type Links = { href(path: string): string; navigate(path: string): void };
const CanvasContext = createContext<{ shown: (node: IdeaNode) => Shown; links: Links }>({ shown: () => ({}), links: { href: path => path, navigate: () => undefined } });

const IDEA_WIDTH = 200, CARD_WIDTH = 180, PHOTO_WIDTH = 220;
const sides = [Position.Top, Position.Right, Position.Bottom, Position.Left];

const buttonClass = (variant: 'outline' | 'secondary' | 'ghost' | 'plain', size: 'sm' | 'icon' | 'default', extra = '') =>
  `ui-button ui-button-${variant} ui-button-${size === 'icon' ? 'square' : size}${extra ? ' ' + extra : ''}`;

function UiButton({ variant, size = 'default', className, loading, children, ...rest }: {
  variant: 'outline' | 'secondary' | 'ghost' | 'plain'; size?: 'sm' | 'icon' | 'default'; className?: string; loading?: boolean; children: ReactNode;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'>) {
  const inert = rest.disabled || loading;
  return <button type="button" data-slot="button" data-variant={variant} data-size={size} className={buttonClass(variant, size, className)}
    aria-busy={loading || undefined} data-disabled={inert ? '' : undefined} {...rest} disabled={inert}>{children}</button>;
}

/** One board per workspace: drop ideas and cards, group them, draw arrows; an arrow between two ideas is a connection. */
export function CanvasBoard(props: CanvasBoardProps) {
  return <ReactFlowProvider><Board {...props} /></ReactFlowProvider>;
}

function Board({ workspaceId, library, trayOpen, toggleTray, href, navigate, readPhoto, placedChange, prompt, ready }: CanvasBoardProps) {
  const canvas = useCanvas(workspaceId);
  const { nodes, edges, ideas, setNodes, setEdges, setIdeas } = canvas;
  const flow = useReactFlow<FlowNode, FlowEdge>();
  const board = useRef<HTMLDivElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const courses = library?.courses;
  const documents = useMemo(() => new Map(library?.documents.map(document => [document.id, document])), [library?.documents]);
  const placed = useMemo(() => new Map(nodes.flatMap(node => node.type === 'idea' ? [[ideaKey(node.data.ref), node.id] as const] : [])), [nodes]);
  useEffect(() => { placedChange(placed); }, [placed, placedChange]);

  const shown = useCallback((node: IdeaNode): Shown => {
    const idea = ideas[node.id];
    if (!idea) return {};
    const course = courses?.find(item => item.id === idea.courseId);
    const tint = course ? courseTint(course) : undefined;
    if (idea.due) return { idea, tint, href: practicePath(course?.id) };
    const ref = node.data.ref;
    const learningId = ref.kind === 'learning' ? ref.id : ref.kind === 'point' ? ref.learningId : undefined;
    if (learningId) return { idea, tint, href: workspacePath(idea.workspaceId ?? workspaceId) + '?' + learningParam + '=' + encodeURIComponent(learningId) };
    const document = idea.documentId ? documents.get(idea.documentId) : undefined;
    return { idea, tint, href: document ? resourcePath(document, idea.page) : undefined };
  }, [ideas, courses, documents, workspaceId]);
  const context = useMemo(() => ({ shown, links: { href, navigate } }), [shown, href, navigate]);

  function middle(): XYPosition {
    const box = board.current?.getBoundingClientRect();
    return box ? flow.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 }) : { x: 0, y: 0 };
  }

  function centre(): XYPosition {
    return freeSpot(middle());
  }

  /** The first spot below `point` where a new card would not cover another (groups aside). */
  function freeSpot(point: XYPosition): XYPosition {
    const boxes = nodes.filter(node => node.type !== 'group').flatMap(node => {
      const internal = flow.getInternalNode(node.id);
      return internal ? [{ ...internal.internals.positionAbsolute, width: internal.measured.width ?? IDEA_WIDTH, height: internal.measured.height ?? 48 }] : [];
    });
    const clear = (at: XYPosition) => boxes.every(box => at.x - IDEA_WIDTH / 2 > box.x + box.width + 8 || at.x + IDEA_WIDTH / 2 < box.x - 8
      || at.y - 24 > box.y + box.height + 8 || at.y + 40 < box.y - 8);
    for (let step = 0; step < 40; step++) {
      const at = { x: point.x + (step % 2 ? IDEA_WIDTH + 24 : 0) * (step % 4 === 3 ? -1 : 1), y: point.y + Math.floor(step / 2) * 72 };
      if (clear(at)) return at;
    }
    return point;
  }

  /** Places a node centred on `at`, inside the group under that point if there is one. */
  function add(node: FlowNode, at: XYPosition) {
    const width = node.width ?? IDEA_WIDTH;
    const position = { x: Math.round(at.x - width / 2), y: Math.round(at.y - 24) };
    setNodes(current => {
      const group = groupAt(current, at);
      const placedNode = { ...node, selected: true, position: group ? { x: position.x - group.position.x, y: position.y - group.position.y } : position, ...(group ? { parentId: group.id } : {}) } as FlowNode;
      const rest = current.map(item => item.selected ? { ...item, selected: false } : item);
      return node.type === 'group' ? [placedNode, ...rest] : [...rest, placedNode];
    });
  }

  function focus(nodeId: string) {
    setNodes(current => current.map(node => ({ ...node, selected: node.id === nodeId })));
    void flow.fitView({ nodes: [{ id: nodeId }], maxZoom: 1.2, duration: 200 });
  }

  function addIdea(idea: TrayIdea, at = centre()) {
    const existing = placed.get(ideaKey(idea.ref));
    if (existing) { focus(existing); return; }
    const id = crypto.randomUUID();
    setIdeas(current => ({ ...current, [id]: { ref: idea.ref, ...(idea.courseId ? { courseId: idea.courseId } : {}) } }));
    add({ id, type: 'idea', position: at, width: IDEA_WIDTH, data: { ref: idea.ref } }, at);
  }

  // The tray lives in Angular; it reaches the board through this handle, rebuilt each render so it sees current state.
  const handle = useRef<CanvasBoardHandle | null>(null);
  useLayoutEffect(() => { handle.current = { addIdea: idea => addIdea(idea), refresh: canvas.refresh }; });
  useEffect(() => {
    ready({ addIdea: idea => handle.current?.addIdea(idea), refresh: () => handle.current?.refresh() ?? Promise.resolve() });
    return () => ready(null);
  }, [ready]);

  function addCard() {
    add({ id: crypto.randomUUID(), type: 'card', position: { x: 0, y: 0 }, width: CARD_WIDTH, data: { card: {}, editing: true } }, centre());
  }

  async function addPhoto(file: File) {
    const at = centre();
    setUploading(true);
    try {
      const { snapshotId } = await canvasApi.photo(workspaceId, await readPhoto(file));
      add({ id: crypto.randomUUID(), type: 'card', position: at, width: PHOTO_WIDTH, data: { card: { snapshotId } } }, at);
    } catch (failure) { canvas.setError(errorText(failure)); }
    finally { setUploading(false); }
  }

  /** Groups the selected loose cards, or starts an empty group in the middle of the view. */
  function addGroup() {
    const id = crypto.randomUUID();
    const chosen = nodes.filter(node => node.selected && node.type !== 'group' && !node.parentId);
    const frame = groupFrame(chosen.flatMap(node => {
      const internal = flow.getInternalNode(node.id);
      return internal ? [{ ...internal.internals.positionAbsolute, width: internal.measured.width ?? IDEA_WIDTH, height: internal.measured.height ?? 48 }] : [];
    }));
    if (!frame) {
      const at = middle();
      add({ id, type: 'group', position: at, width: 320, height: 220, zIndex: -1, data: { title: '', editing: true } }, { x: at.x, y: at.y - 86 });
      return;
    }
    const inside = new Set(chosen.map(node => node.id));
    setNodes(current => [
      { id, type: 'group', position: { x: frame.x, y: frame.y }, width: frame.width, height: frame.height, zIndex: -1, selected: true, data: { title: '', editing: true } } as FlowNode,
      ...current.map(node => inside.has(node.id)
        ? { ...node, selected: false, parentId: id, position: { x: node.position.x - frame.x, y: node.position.y - frame.y } } as FlowNode
        : node.selected ? { ...node, selected: false } : node),
    ]);
  }

  function onDrop(event: DragEvent) {
    const raw = event.dataTransfer.getData(ideaMime);
    if (!raw) return;
    event.preventDefault();
    try { addIdea(JSON.parse(raw) as TrayIdea, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })); } catch { /* not an idea */ }
  }

  const between = (edge: FlowEdge, a: string, b: string) => (edge.source === a && edge.target === b) || (edge.source === b && edge.target === a);

  async function onConnect({ source, target }: Connection) {
    const from = nodes.find(node => node.id === source), to = nodes.find(node => node.id === target);
    if (!from || !to || from.id === to.id || from.type === 'group' || to.type === 'group' || edges.some(edge => between(edge, from.id, to.id))) return;
    if (from.type !== 'idea' || to.type !== 'idea') { setEdges(current => [...current, plainEdge({ id: crypto.randomUUID(), from: from.id, to: to.id })]); return; }
    try {
      const connection = await connectionsApi.create(from.data.ref, to.data.ref);
      setEdges(current => current.some(edge => edge.id === 'link:' + connection.id) ? current
        : [...current, linkEdge({ connectionId: connection.id, from: from.id, to: to.id, status: 'confirmed' })]);
      prompt(connection.prompt);
    } catch (failure) { canvas.setError(errorText(failure)); }
  }

  /** Removing a group frees its cards instead of removing them too. */
  const onBeforeDelete: OnBeforeDelete<FlowNode, FlowEdge> = async ({ nodes: removing, edges: cut }) => {
    const groups = new Set(removing.filter(node => node.type === 'group').map(node => node.id));
    const kept = removing.filter(node => node.type === 'group' || node.selected || !node.parentId || !groups.has(node.parentId));
    const gone = new Set(kept.map(node => node.id));
    return { nodes: kept, edges: cut.filter(edge => edge.selected || gone.has(edge.source) || gone.has(edge.target)) };
  };

  const onNodesChange = useCallback((changes: NodeChangeset<FlowNode>) => {
    const removed = new Set(changes.getByType('remove').map(change => change.id));
    if (!removed.size) { canvas.onNodesChange(changes); return; }
    setNodes(current => {
      const before = new Map(current.map(node => [node.id, node]));
      return changes.applyTo(current).map(node => node.parentId && removed.has(node.parentId) ? release(node, before.get(node.parentId)!) : node);
    });
    // Only the stable onNodesChange of the canvas state is used, not the whole (per-render) canvas object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas.onNodesChange, setNodes]);

  function onNodeDragStop(_event: unknown, _node: FlowNode, dragged: FlowNode[]) {
    setNodes(current => {
      let changed = false;
      const next = current.map(node => {
        if (node.type === 'group' || !dragged.some(item => item.id === node.id)) return node;
        const internal = flow.getInternalNode(node.id);
        if (!internal) return node;
        const absolute = internal.internals.positionAbsolute;
        const middle = { x: absolute.x + (internal.measured.width ?? 0) / 2, y: absolute.y + (internal.measured.height ?? 0) / 2 };
        const group = groupAt(current, middle);
        if ((group?.id ?? undefined) === node.parentId) return node;
        changed = true;
        const { parentId: _old, ...free } = node;
        return (group ? { ...free, parentId: group.id, position: { x: absolute.x - group.position.x, y: absolute.y - group.position.y } }
          : { ...free, position: { ...absolute } }) as FlowNode;
      });
      return changed ? next : current;
    });
  }

  return <CanvasContext.Provider value={context}>
    <div ref={board} className="canvas-board" onDragOver={event => { if (event.dataTransfer.types.includes(ideaMime)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } }}
      onDrop={onDrop}>
      {canvas.loaded && <ReactFlow<FlowNode, FlowEdge> fitView fitViewOptions={{ maxZoom: 1, padding: 0.15 }} nodes={nodes} edges={edges} onNodesChange={onNodesChange} onEdgesChange={canvas.onEdgesChange}
        nodeTypes={nodeTypes} edgeTypes={edgeTypes} onConnect={connection => void onConnect(connection)} onBeforeDelete={onBeforeDelete}
        onNodeDragStop={onNodeDragStop} connectionMode={ConnectionMode.Loose} connectionLineType={ConnectionLineType.Straight}
        defaultEdgeOptions={{ markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: 'var(--imprint-muted)' } }}
        elevateNodesOnSelect={false} minZoom={0.2} maxZoom={2} proOptions={{ hideAttribution: true }} aria-label="Canvas">
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} className="canvas-dots" />
        <Controls showInteractive={false} position="bottom-right" className="canvas-controls" />
        <Panel position="top-left" className="canvas-tools">
          <UiButton variant={trayOpen ? 'secondary' : 'outline'} size="sm" className="canvas-tray-toggle" aria-pressed={trayOpen} onClick={toggleTray}><Lightbulb size={15} />Ideas</UiButton>
          <UiButton variant="outline" size="sm" onClick={addCard}><StickyNote size={15} />Card</UiButton>
          <UiButton variant="outline" size="sm" loading={uploading} onClick={() => photoInput.current?.click()}><Camera size={15} />Photo</UiButton>
          <UiButton variant="outline" size="sm" onClick={addGroup}><Frame size={15} />Group</UiButton>
          <input ref={photoInput} type="file" accept="image/jpeg,image/png,image/webp" hidden
            onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void addPhoto(file); }} />
        </Panel>
      </ReactFlow>}
      {canvas.error && <div data-slot="alert" role="alert" className="ui-alert ui-alert-destructive canvas-error">
        <div className="ui-alert-description">{canvas.error}</div>
        <UiButton variant="plain" className="ui-alert-dismiss" aria-label="Dismiss alert" onClick={() => canvas.setError('')}><X size={16} aria-hidden="true" /></UiButton>
      </div>}
    </div>
  </CanvasContext.Provider>;
}

function groupAt(nodes: FlowNode[], point: XYPosition): GroupNode | undefined {
  return nodes.filter((node): node is GroupNode => node.type === 'group' && point.x >= node.position.x && point.y >= node.position.y
    && point.x <= node.position.x + (node.width ?? 0) && point.y <= node.position.y + (node.height ?? 0))
    .sort((a, b) => (a.width ?? 0) * (a.height ?? 0) - (b.width ?? 0) * (b.height ?? 0))[0];
}

function release(node: FlowNode, group: FlowNode): FlowNode {
  const { parentId: _gone, ...free } = node;
  return { ...free, position: { x: node.position.x + group.position.x, y: node.position.y + group.position.y } } as FlowNode;
}

/** React Flow shows a node only once it is measured, so autoFocus would miss; focus after it appears. */
function useFocusWhen<T extends HTMLElement>(when: boolean | undefined) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!when) return;
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => ref.current?.focus()));
    return () => cancelAnimationFrame(frame);
  }, [when]);
  return ref;
}

function Handles() {
  return <>{sides.map(side => <Handle key={side} id={side} type="source" position={side} className="canvas-handle" />)}</>;
}

function NodeTools({ id, visible, href, edit }: { id: string; visible: boolean; href?: string; edit?: () => void }) {
  const flow = useReactFlow();
  const { links } = useContext(CanvasContext);
  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (!href || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    links.navigate(href);
  }
  return <NodeToolbar isVisible={visible} position={Position.Top} className="canvas-node-tools">
    {href && <a href={links.href(href)} onClick={open} data-slot="button" data-variant="ghost" className={buttonClass('ghost', 'sm')}><ArrowUpRight size={14} />Open</a>}
    {edit && <UiButton variant="ghost" size="sm" onClick={edit}><Pencil size={14} />Edit</UiButton>}
    <UiButton variant="ghost" size="icon" aria-label="Remove from canvas" title="Remove from canvas" onClick={() => void flow.deleteElements({ nodes: [{ id }] })}>
      <Trash2 size={14} /></UiButton>
  </NodeToolbar>;
}

function IdeaNodeView(props: NodeProps<IdeaNode>) {
  const { shown } = useContext(CanvasContext);
  const { idea, tint, href } = shown(props as unknown as IdeaNode);
  return <>
    <NodeTools id={props.id} visible={props.selected} href={href} />
    <div className="canvas-idea" data-tint={tint} data-due={idea?.due || undefined} data-missing={idea ? undefined : true} aria-label={idea?.title ?? (idea?.due ? 'Due' : undefined)}>
      {idea?.title && <span className="canvas-idea-title">{idea.title}</span>}
      <Handles />
    </div>
  </>;
}

function CardNodeView({ id, data, selected }: NodeProps<CardNode>) {
  const flow = useReactFlow<FlowNode, FlowEdge>();
  const { card, editing } = data;
  const field = useFocusWhen<HTMLTextAreaElement>(editing);
  function finish(text: string) {
    if (!text.trim()) { void flow.deleteElements({ nodes: [{ id }] }); return; }
    flow.updateNodeData(id, { card: { text: text.trim() }, editing: false });
  }
  return <>
    <NodeTools id={id} visible={selected && !editing} edit={card.snapshotId ? undefined : () => flow.updateNodeData(id, { editing: true })} />
    <NodeResizer isVisible={selected && !editing} minWidth={120} minHeight={card.snapshotId ? 80 : 44} keepAspectRatio={!!card.snapshotId} lineClassName="canvas-resize-line" handleClassName="canvas-resize-handle" />
    <div className="canvas-card" data-photo={card.snapshotId ? true : undefined}>
      {card.snapshotId ? <img src={'/api/snapshots/' + encodeURIComponent(card.snapshotId)} alt="Photo of paper" draggable={false} />
        : editing ? <textarea ref={field} data-slot="textarea" className="ui-textarea canvas-card-text nodrag nowheel" aria-label="Card" defaultValue={card.text ?? ''} maxLength={200} rows={3}
          onBlur={event => finish(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey))) { event.preventDefault(); event.currentTarget.blur(); } }} />
        : <p className="canvas-card-text" onDoubleClick={() => flow.updateNodeData(id, { editing: true })}>{card.text}</p>}
      <Handles />
    </div>
  </>;
}

function GroupNodeView({ id, data, selected }: NodeProps<GroupNode>) {
  const flow = useReactFlow<FlowNode, FlowEdge>();
  const field = useFocusWhen<HTMLInputElement>(data.editing);
  return <>
    <NodeTools id={id} visible={selected} />
    <NodeResizer isVisible={selected} minWidth={160} minHeight={100} lineClassName="canvas-resize-line" handleClassName="canvas-resize-handle" />
    <div className="canvas-group">
      <input ref={field} className="canvas-group-title nodrag" aria-label="Group name" value={data.title} maxLength={80}
        onChange={event => flow.updateNodeData(id, { title: event.target.value })} onBlur={() => { if (data.editing) flow.updateNodeData(id, { editing: false }); }}
        onKeyDown={event => { if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur(); }} />
    </div>
  </>;
}

/** Where the line from this node's centre towards the other's leaves this node's box. */
function exit(node: InternalNode<FlowNode>, other: InternalNode<FlowNode>): XYPosition {
  const centre = (item: InternalNode<FlowNode>) => ({ x: item.internals.positionAbsolute.x + (item.measured.width ?? 0) / 2, y: item.internals.positionAbsolute.y + (item.measured.height ?? 0) / 2 });
  const from = centre(node), to = centre(other);
  const dx = to.x - from.x, dy = to.y - from.y;
  if (!dx && !dy) return from;
  const scale = Math.min(dx ? (node.measured.width ?? 0) / 2 / Math.abs(dx) : Infinity, dy ? (node.measured.height ?? 0) / 2 / Math.abs(dy) : Infinity);
  return { x: from.x + dx * scale, y: from.y + dy * scale };
}

function FloatingEdge({ id, source, target, data, markerEnd, selected }: EdgeProps<FlowEdge>) {
  const from = useInternalNode<FlowNode>(source), to = useInternalNode<FlowNode>(target);
  if (!from || !to) return null;
  const a = exit(from, to), b = exit(to, from);
  const [path, labelX, labelY] = getStraightPath({ sourceX: a.x, sourceY: a.y, targetX: b.x, targetY: b.y });
  const link = data?.link;
  return <>
    <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={16}
      className={'canvas-edge' + (link?.status === 'suggested' ? ' canvas-edge-suggested' : '') + (selected ? ' canvas-edge-selected' : '')} />
    {link?.note && <EdgeLabelRenderer>
      <div className="canvas-edge-label nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>{link.note}</div>
    </EdgeLabelRenderer>}
  </>;
}

const nodeTypes = { idea: IdeaNodeView, card: CardNodeView, group: GroupNodeView };
const edgeTypes = { floating: FloatingEdge };
