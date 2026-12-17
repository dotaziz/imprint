/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The plugin sandbox. The host loads frameDocument() into <iframe sandbox="allow-scripts">, served with FRAME_CSP.
 * Plugin code never runs in the frame's document: it runs in a Worker created there, with no DOM, no parent,
 * no navigation and, under FRAME_CSP, no network. The frame's own script (frameShim) only relays messages
 * and draws the node trees the worker sends, through a fixed list of tags and attributes.
 * frameShim and workerRuntime are serialised with toString(), so they must not use anything outside their bodies.
 */

export const FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'";

const BASE_CSS = `html,body{margin:0;background:transparent;color:var(--imprint-text);font-family:var(--imprint-font-ui);font-size:var(--imprint-text-md);line-height:var(--imprint-leading-ui)}
button,input,textarea,select{font:inherit;color:var(--imprint-text);background:var(--imprint-surface);border:1px solid var(--imprint-control-border);border-radius:var(--imprint-radius-control)}
button{min-height:var(--imprint-control-height);padding:0 var(--imprint-space-3);cursor:pointer}
button:hover{background:var(--imprint-subtle)}
input,textarea,select{padding:var(--imprint-space-2)}
:focus-visible{outline:var(--imprint-focus-width) solid var(--imprint-focus);outline-offset:var(--imprint-focus-offset)}
code,pre{font-family:var(--imprint-font-mono)}
pre{background:var(--imprint-subtle);padding:var(--imprint-space-3);border-radius:var(--imprint-radius-small);overflow:auto}
table{border-collapse:collapse}th,td{border-bottom:1px solid var(--imprint-border);padding:var(--imprint-space-2);text-align:left}
.muted{color:var(--imprint-muted)}`;

/** Runs inside the plugin's Worker. `load` wraps the plugin's main.js as a CommonJS module. */
export function workerRuntime(load: (module: { exports: any }, exports: any, require: (name: string) => unknown) => void) {
  const scope = self as any;
  const post = (message: any) => scope.postMessage(Object.assign({ v: 1 }, message));
  const crash = (error: any) => post({ type: 'crash', message: String((error && error.message) || error || 'Plugin error').slice(0, 300) });
  const h = (tag: string, props?: any, ...children: any[]) => ({ tag, props: props || {}, children });
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  const commands = new Map<string, any>(), views = new Map<string, any>(), blocks = new Map<string, any>();
  let handlers = new Map<number, (value: any) => void>();
  let nextCall = 1, nextHandler = 1, granted: string[] = [], blockType = '', blockSource = '';

  const call = (method: string, params: any) => new Promise<any>((resolve, reject) => {
    const id = nextCall++;
    pending.set(id, { resolve, reject });
    post({ type: 'call', id, method, params: params === undefined ? {} : params });
  });
  const serialize = (node: any, depth: number): any => {
    if (depth > 64 || node === null || node === undefined || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map(child => serialize(child, depth + 1));
    if (typeof node !== 'object' || typeof node.tag !== 'string') return null;
    const props: any = {};
    for (const key of Object.keys(node.props || {})) {
      const value = node.props[key];
      if (typeof value === 'function') { if (/^on[A-Z]/.test(key)) { const id = nextHandler++; handlers.set(id, value); props[key] = { handler: id }; } }
      else if (['string', 'number', 'boolean'].includes(typeof value)) props[key] = value;
    }
    return { tag: node.tag, props, children: (node.children || []).map((child: any) => serialize(child, depth + 1)) };
  };
  const surface = { show(node: any) { handlers = new Map(); post({ type: 'show', tree: serialize(node, 0) }); } };
  const imprint = Object.freeze({
    get permissions() { return granted.slice(); },
    commands: Object.freeze({ add(command: any) { if (command && typeof command.run === 'function') commands.set(String(command.id), command); } }),
    views: Object.freeze({ add(view: any) { if (view && typeof view.render === 'function') views.set(String(view.id), view); }, open: (id: string) => call('views.open', { id }).then(() => undefined) }),
    blocks: Object.freeze({ add(type: string, render: any) { if (typeof render === 'function') blocks.set(String(type), render); } }),
    learnings: Object.freeze({ list: (filter?: any) => call('learnings.list', filter || {}) }),
    map: Object.freeze({ get: () => call('map.get', {}) }),
    library: Object.freeze({ list: () => call('library.list', {}) }),
    search: (query: string, options?: any) => call('search', Object.assign({ query }, options || {})),
    ask: (prompt: string) => call('ask', { prompt }),
    notes: Object.freeze({ create: (note: any) => call('notes.create', note) }),
    data: Object.freeze({ load: () => call('data.load', {}), save: (value: any) => call('data.save', { value }).then(() => undefined) }),
  });
  const module = { exports: {} as any };
  const sdk = Object.freeze({ h, definePlugin: (plugin: any) => plugin });
  const require = (name: string) => { if (name === 'imprint-plugin') return sdk; throw new Error('Plugins can only require "imprint-plugin".'); };
  const renderBlock = async () => {
    const render = blocks.get(blockType);
    if (!render) throw new Error('This plugin has no ' + blockType + ' block.');
    await render(blockSource, surface);
  };

  scope.addEventListener('unhandledrejection', (event: any) => crash(event.reason));
  scope.onmessage = async (event: any) => {
    const message = event.data || {};
    try {
      if (message.type === 'init') {
        granted = Array.isArray(message.granted) ? message.granted.slice() : [];
        const plugin = module.exports && (module.exports.default || module.exports);
        if (!plugin || typeof plugin.activate !== 'function') throw new Error('main.js must export activate(imprint).');
        await plugin.activate(imprint);
        post({ type: 'ready', registrations: {
          commands: [...commands.values()].map(c => ({ id: String(c.id), name: String(c.name) })),
          views: [...views.values()].map(v => ({ id: String(v.id), title: String(v.title) })),
          blocks: [...blocks.keys()],
        } });
        if (message.mode === 'view') {
          const view = views.get(message.target);
          if (!view) throw new Error('This plugin has no ' + message.target + ' view.');
          await view.render(surface);
        }
        if (message.mode === 'block') { blockType = String(message.target); blockSource = String(message.source || ''); await renderBlock(); }
      } else if (message.type === 'result') {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        if (waiting) { if (message.ok) waiting.resolve(message.value); else waiting.reject(new Error(message.error)); }
      } else if (message.type === 'invoke') {
        const command = commands.get(message.command);
        try { if (!command) throw new Error('Unknown command.'); await command.run(); post({ type: 'done', id: message.id, ok: true }); }
        catch (error: any) { post({ type: 'done', id: message.id, ok: false, error: String((error && error.message) || error) }); }
      } else if (message.type === 'event') {
        const handler = handlers.get(message.handler);
        if (handler) await handler(message.value);
      } else if (message.type === 'source') {
        blockSource = String(message.source || '');
        await renderBlock();
      }
    } catch (error) { crash(error); }
  };
  try { load(module, module.exports, require); } catch (error) { crash(error); }
}

/** Runs in the sandboxed frame's document. */
export function frameShim(payload: { worker: string; styles: string }) {
  const doc = document, root = doc.getElementById('root')!;
  const HTML = new Set(['div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'small', 'code', 'pre', 'blockquote', 'hr', 'br',
    'table', 'thead', 'tbody', 'tr', 'th', 'td', 'button', 'input', 'textarea', 'select', 'option', 'label', 'section', 'header', 'footer', 'progress', 'img', 'svg']);
  const SVG = new Set(['g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'title']);
  const ATTRS = new Set(['class', 'title', 'role', 'style', 'id', 'colspan', 'rowspan', 'type', 'value', 'placeholder', 'checked', 'disabled', 'min', 'max', 'step', 'rows',
    'name', 'for', 'alt', 'width', 'height', 'src', 'selected', 'tabindex', 'maxlength', 'readonly']);
  const SVG_ATTRS = new Set(['class', 'viewBox', 'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'points', 'fill', 'stroke', 'stroke-width',
    'stroke-linecap', 'stroke-linejoin', 'transform', 'text-anchor', 'font-size', 'opacity', 'role', 'style']);
  const INPUT_TYPES = new Set(['text', 'number', 'checkbox', 'radio', 'range', 'search']);
  const EVENTS: Record<string, string> = { onClick: 'click', onInput: 'input', onChange: 'change', onKeyDown: 'keydown' };
  const NS = 'http://www.w3.org/2000/svg';
  const bound = new WeakMap<Element, Record<string, number>>();
  let port: MessagePort | null = null, worker: Worker | null = null, budget = 0;
  const toHost = (message: any) => { if (port) port.postMessage(message); };

  const style = doc.createElement('style');
  style.textContent = payload.styles;
  doc.head.append(style);

  const allowed = (tag: string, svg: boolean, key: string, value: unknown) => {
    if (!['string', 'number', 'boolean'].includes(typeof value) || String(value).length > (key === 'src' ? 500_000 : 2000)) return false;
    if (key === 'style') return !/url\s*\(|@import|expression|javascript:/i.test(String(value));
    if (key === 'src') return tag === 'img' && /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(String(value));
    if (key === 'type' && tag === 'input') return INPUT_TYPES.has(String(value));
    if (key === 'type') return false;
    return (svg ? SVG_ATTRS : ATTRS).has(key) || /^aria-[a-z]+$/.test(key) || /^data-[a-z-]+$/.test(key);
  };
  const children = (list: any[], out: any[] = []) => {
    for (const child of list || []) {
      if (Array.isArray(child)) children(child, out);
      else if (typeof child === 'string' || typeof child === 'number') out.push(String(child));
      else if (child && typeof child === 'object' && typeof child.tag === 'string') out.push(child);
    }
    return out;
  };
  const listen = (element: Element, event: string) => element.addEventListener(event, (e: Event) => {
    const id = bound.get(element)?.[event];
    if (!id || !worker) return;
    const target = e.target as HTMLInputElement;
    const value = event === 'keydown' ? (e as KeyboardEvent).key : event === 'click' ? null : target.type === 'checkbox' || target.type === 'radio' ? target.checked : target.value;
    worker.postMessage({ type: 'event', handler: id, value });
  });
  const syncProps = (element: Element, tag: string, svg: boolean, props: Record<string, unknown>) => {
    const wanted = new Map<string, string>(), events: Record<string, number> = {};
    for (const key of Object.keys(props)) {
      const value = props[key] as any;
      if (EVENTS[key] && value && Number.isSafeInteger(value.handler)) { events[EVENTS[key]] = value.handler; continue; }
      if (!allowed(tag, svg, key, value) || value === false) continue;
      wanted.set(key === 'for' ? 'for' : key, value === true ? '' : String(value));
    }
    if (tag === 'button') wanted.set('type', 'button');
    for (const attribute of [...element.attributes]) if (!wanted.has(attribute.name)) element.removeAttribute(attribute.name);
    for (const [key, value] of wanted) if (element.getAttribute(key) !== value) element.setAttribute(key, value);
    const field = element as HTMLInputElement;
    if ((tag === 'input' || tag === 'textarea' || tag === 'select') && wanted.has('value') && field.value !== wanted.get('value')) field.value = wanted.get('value')!;
    if (tag === 'input') field.checked = wanted.has('checked');
    const previous = bound.get(element) || {};
    for (const event of Object.keys(events)) if (!previous[event]) listen(element, event);
    bound.set(element, Object.assign(Object.fromEntries(Object.keys(previous).map(event => [event, 0])), events));
  };
  const create = (spec: any, svg: boolean): Node | null => {
    if (typeof spec === 'string') return doc.createTextNode(spec);
    const tag = String(spec.tag).toLowerCase(), inSvg = svg || tag === 'svg';
    if (!(svg ? SVG.has(tag) : HTML.has(tag))) return null;
    const element = inSvg ? doc.createElementNS(NS, tag) : doc.createElement(tag);
    syncProps(element, tag, inSvg, spec.props || {});
    sync(element, children(spec.children), inSvg);
    return element;
  };
  function sync(parent: Element, specs: any[], svg: boolean) {
    let index = 0;
    for (const spec of specs) {
      if (++budget > 5000) break;
      const existing = parent.childNodes[index] as any;
      if (typeof spec === 'string') {
        if (existing && existing.nodeType === 3) { if (existing.data !== spec) existing.data = spec; }
        else { const node = doc.createTextNode(spec); if (existing) parent.replaceChild(node, existing); else parent.append(node); }
        index++; continue;
      }
      const tag = String(spec.tag).toLowerCase();
      if (existing && existing.nodeType === 1 && existing.localName === tag && (svg || tag === 'svg') === (existing.namespaceURI === NS)) {
        syncProps(existing, tag, svg || tag === 'svg', spec.props || {});
        sync(existing, children(spec.children), svg || tag === 'svg');
        index++; continue;
      }
      const node = create(spec, svg);
      if (!node) continue;
      if (existing) parent.replaceChild(node, existing); else parent.append(node);
      index++;
    }
    while (parent.childNodes.length > index) parent.lastChild!.remove();
  }
  const render = (tree: any) => { budget = 0; sync(root, children([tree]), false); };
  const theme = (tokens: any) => {
    if (!tokens || typeof tokens !== 'object') return;
    for (const key of Object.keys(tokens)) {
      const value = tokens[key];
      if (typeof value !== 'string' || value.length > 300 || /[;{}<]/.test(value)) continue;
      if (/^--imprint-[a-z0-9-]+$/.test(key)) doc.documentElement.style.setProperty(key, value);
      if (key === 'color-scheme' && (value === 'light' || value === 'dark')) doc.documentElement.style.colorScheme = value;
    }
  };

  try {
    worker = new Worker(URL.createObjectURL(new Blob([payload.worker], { type: 'text/javascript' })));
    worker.onmessage = event => { const message = event.data; if (message && message.type === 'show') render(message.tree); else toHost(message); };
    worker.onerror = event => { event.preventDefault(); toHost({ v: 1, type: 'crash', message: String(event.message || 'Plugin error').slice(0, 300) }); };
  } catch (error: any) { setTimeout(() => toHost({ v: 1, type: 'crash', message: String(error && error.message) }), 0); }
  window.addEventListener('message', event => {
    if (port || event.source !== window.parent || !event.ports[0]) return;
    port = event.ports[0];
    port.onmessage = message => {
      const data = message.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'init' || data.type === 'theme') theme(data.theme);
      if (data.type !== 'theme' && worker) worker.postMessage(Object.assign({}, data, { theme: undefined }));
    };
  });
  new ResizeObserver(() => toHost({ v: 1, type: 'size', height: Math.ceil(root.getBoundingClientRect().height) })).observe(root);
}

/** Inline-safe JSON: no "<" can close the script element. */
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
/** esbuild's keepNames helper, in case the serialised functions were compiled with it. */
const helpers = 'var __name = function (target) { return target; };';

export function workerSource(code: string) {
  return `${helpers}\n(${workerRuntime.toString()})(function (module, exports, require) {\n${code}\n});\n`;
}

/** The frame's whole document. Plugin code and styles travel as JSON data, never as markup. */
export function frameDocument(plugin: { code: string; styles?: string }) {
  const payload = scriptJson({ worker: workerSource(plugin.code), styles: plugin.styles ?? '' });
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">`
    + `<style>${BASE_CSS}</style></head><body><div id="root"></div><script>${helpers}\n(${frameShim.toString()})(${payload});</script></body></html>`;
}
