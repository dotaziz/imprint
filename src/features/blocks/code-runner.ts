import { DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import type { BlockResult, CodeBlock } from '../../../shared/blocks';

type CodeResult = Extract<BlockResult, { kind: 'code' }>;
export type Run = Pick<CodeResult, 'tests' | 'output'> & { error: string; timedOut: boolean };
type Assets = { loader: string; asm: string; lock: string; wasm: ArrayBuffer; stdlib: ArrayBuffer };
export type RunnerState = 'starting' | 'ready' | 'failed';

const RUN_MS = { python: 10_000, javascript: 5_000 };
const FIRST_PYTHON_MS = 60_000;
const CONNECT_MS = 5_000;
/** The Angular build copies pyodide's runtime here (angular.json assets), replacing Vite's ?raw / ?url imports. */
const PYODIDE = '/pyodide/';

async function fetched(name: string) {
  const response = await fetch(PYODIDE + name);
  if (!response.ok) throw new Error('Python could not be loaded.');
  return response;
}
const text = async (name: string) => (await fetched(name)).text();
const bytes = async (name: string) => (await fetched(name)).arrayBuffer();

/** Pyodide ships with Imprint and is read from Imprint's own files once per session; the sealed frame gets the bytes, never a URL. */
let python: Promise<Assets> | null = null;
function pythonAssets() {
  python ??= Promise.all([text('pyodide.js'), text('pyodide.asm.mjs'), text('pyodide-lock.json'), bytes('pyodide.asm.wasm'), bytes('python_stdlib.zip')])
    .then(([loader, asm, lock, wasm, stdlib]) => ({ loader, asm, lock, wasm, stdlib }))
    .catch(error => { python = null; throw error; });
  return python;
}

/**
 * useCodeRunner: runs code in /api/blocks/code-frame, an opaque-origin frame with no network, reached only through a MessageChannel.
 * The frame is rebuilt after a run that times out, so a stuck program never holds the block.
 * Call in an injection context; `frame` is the hidden iframe (a viewChild), `enabled` false skips the runner (feedback).
 */
export function injectCodeRunner(language: () => CodeBlock['language'], enabled: () => boolean, frame: () => HTMLIFrameElement | undefined) {
  let port: MessagePort | null = null;
  const pending = new Map<number, (run: Run) => void>();
  let warmed = false;
  let nextId = 1;
  const generation = signal(0);
  const state = signal<RunnerState>('starting');
  const settle = (id: number, run: Run) => { const resolve = pending.get(id); pending.delete(id); resolve?.(run); };

  effect(onCleanup => {
    const iframe = frame();
    const lang = language();
    generation();
    if (!enabled() || !iframe) return;
    untracked(() => {
      const channel = new MessageChannel();
      let disposed = false;
      warmed = false;
      state.set('starting');
      const connectTimer = window.setTimeout(() => { if (!port && !disposed) state.set('failed'); }, CONNECT_MS);
      channel.port1.onmessage = event => {
        const data = event.data as { type?: string; id?: number; ok?: boolean; tests?: Run['tests']; output?: string; error?: string; timedOut?: boolean } | null;
        if (!data || typeof data !== 'object') return;
        if (data.type === 'ready') {
          window.clearTimeout(connectTimer);
          port = channel.port1;
          if (lang === 'javascript') { state.set('ready'); return; }
          pythonAssets().then(assets => { if (!disposed) channel.port1.postMessage({ type: 'assets', assets }); }, () => { if (!disposed) state.set('failed'); });
        } else if (data.type === 'warm') {
          warmed = !!data.ok;
          state.set(data.ok ? 'ready' : 'failed');
          if (!data.ok) console.error('Python did not start:', data.error);
        } else if (data.type === 'result' && typeof data.id === 'number') {
          settle(data.id, { tests: Array.isArray(data.tests) ? data.tests.slice(0, 12) : [], output: String(data.output ?? '').slice(0, 4000),
            error: data.ok ? String(data.error ?? '') : String(data.error || 'The code could not run.'), timedOut: !!data.timedOut });
          if (data.timedOut) generation.update(value => value + 1);
        }
      };
      const connect = () => { iframe.contentWindow?.postMessage('imprint:connect', '*', [channel.port2]); };
      iframe.addEventListener('load', connect, { once: true });
      iframe.src = '/api/blocks/code-frame';
      onCleanup(() => {
        disposed = true;
        window.clearTimeout(connectTimer);
        iframe.removeEventListener('load', connect);
        channel.port1.close();
        port = null;
        for (const id of [...pending.keys()]) settle(id, { tests: [], output: '', error: 'Stopped.', timedOut: false });
      });
    });
  });
  inject(DestroyRef).onDestroy(() => { port = null; });

  const run = (code: string, tests: CodeBlock['tests']) => new Promise<Run>(resolve => {
    if (!port) return resolve({ tests: [], output: '', error: 'The runner is not ready yet.', timedOut: false });
    const id = nextId++;
    pending.set(id, resolve);
    const lang = untracked(language);
    const timeout = lang === 'python' && !warmed ? FIRST_PYTHON_MS : RUN_MS[lang];
    port.postMessage({ type: 'run', id, language: lang, code, tests, timeout });
  });

  return { run, state: state.asReadonly() };
}
