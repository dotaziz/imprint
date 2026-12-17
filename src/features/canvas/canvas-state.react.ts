// React island only (canvas-board.react.tsx): the flow state must live in React so dragging stays in step with React Flow.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useEdgesState, useNodesState } from '@xyflow/react';
import type { CanvasIdea, CanvasView } from '../../../shared/canvas';
import { errorText } from '../../lib/api';
import { canvasApi, StaleCanvas } from './canvas-api';
import { docOf, emptyDoc, linkEdge, plainEdge, rebase, toDoc, toFlow, type CanvasDoc, type FlowEdge, type FlowNode } from './model';

const SAVE_DELAY_MS = 500;
type Synced = { doc: CanvasDoc; revision: number; signature: string };

/** The workspace canvas: loaded once, then saved after each change settles; a save that lost a race is replayed onto the newer canvas. */
export function useCanvas(workspaceId: string) {
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>([]);
  const [ideas, setIdeas] = useState<Record<string, CanvasIdea>>({});
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const synced = useRef<Synced | null>(null);
  const saving = useRef(false);
  const latest = useRef<{ nodes: FlowNode[]; edges: FlowEdge[] }>({ nodes, edges });
  // Kept as in the React original: absorb() must see the nodes of the render that scheduled it.
  // eslint-disable-next-line react/refs
  latest.current = { nodes, edges };
  const [saves, setSaves] = useState(0);

  /** Fresh titles and links for the canvas already shown. */
  const adopt = useCallback((view: CanvasView) => {
    setIdeas(view.ideas);
    setEdges(current => [...current.filter(edge => !edge.data?.link), ...view.links.map(linkEdge)]);
  }, [setEdges]);

  const replace = useCallback((view: CanvasView, doc: CanvasDoc) => {
    const selected = new Set(latest.current.nodes.filter(node => node.selected).map(node => node.id));
    setNodes(toFlow(doc).map(node => selected.has(node.id) ? { ...node, selected: true } : node));
    setIdeas(view.ideas);
    setEdges([...doc.edges.map(plainEdge), ...view.links.map(linkEdge)]);
  }, [setNodes, setEdges]);

  /** Takes a newer saved canvas, keeping whatever changed here since the last save. */
  const absorb = useCallback((view: CanvasView) => {
    const base = synced.current;
    const local = toDoc(latest.current.nodes, latest.current.edges);
    const server = docOf(view);
    synced.current = { doc: server, revision: view.revision, signature: JSON.stringify(server) };
    if (!base || JSON.stringify(local) === base.signature) replace(view, server);
    else replace(view, rebase(base.doc, local, server));
  }, [replace]);

  useEffect(() => {
    const controller = new AbortController();
    // A new workspace starts unloaded until its canvas arrives.
    // eslint-disable-next-line react/set-state-in-effect
    setLoaded(false); synced.current = null;
    canvasApi.load(workspaceId, controller.signal).then(view => {
      synced.current = { doc: docOf(view), revision: view.revision, signature: JSON.stringify(docOf(view)) };
      replace(view, docOf(view)); setLoaded(true); setError('');
    }, failure => { if (!controller.signal.aborted) setError(errorText(failure)); });
    return () => controller.abort();
  }, [workspaceId, replace]);

  const refresh = useCallback(async () => {
    try {
      const view = await canvasApi.load(workspaceId);
      if (view.revision === synced.current?.revision) adopt(view);
      else absorb(view);
    } catch (failure) { setError(errorText(failure)); }
  }, [workspaceId, adopt, absorb]);

  const doc = loaded ? toDoc(nodes, edges) : emptyDoc;
  const signature = JSON.stringify(doc);
  const dragging = nodes.some(node => node.dragging || node.resizing);
  useEffect(() => {
    const base = synced.current;
    if (!loaded || dragging || !base || signature === base.signature || saving.current) return;
    const timer = window.setTimeout(async () => {
      saving.current = true;
      try {
        const view = await canvasApi.save(workspaceId, base.revision, doc);
        synced.current = { doc: docOf(view), revision: view.revision, signature: JSON.stringify(docOf(view)) };
        adopt(view);
        setError('');
        setSaves(value => value + 1);
      } catch (failure) {
        if (failure instanceof StaleCanvas) { absorb(failure.current); setSaves(value => value + 1); }
        else setError(errorText(failure));
      } finally {
        saving.current = false;
      }
    }, SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
    // The save is keyed by the signature; doc, adopt and absorb are read fresh when the timer fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, dragging, signature, workspaceId, saves]);

  useEffect(() => {
    const onFocus = () => { if (!saving.current) void refresh(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  return { nodes, setNodes, onNodesChange, edges, setEdges, onEdgesChange, ideas, setIdeas, loaded, error, setError, refresh };
}
export type CanvasState = ReturnType<typeof useCanvas>;
