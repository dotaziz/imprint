/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The sealed code runner. The host loads codeFrameDocument() into <iframe sandbox="allow-scripts"> served with CODE_FRAME_CSP:
 * an opaque origin with no network at all. Code runs in a Worker created there, which inherits that policy.
 * Pyodide's files cannot be fetched from inside, so the host sends their bytes over the MessageChannel and the worker serves
 * them to Pyodide from memory. A run that does not finish in time is stopped by terminating its worker.
 * codeFrameShim and codeWorker are serialised with toString(), so they must not use anything outside their bodies.
 */

export const CODE_FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline' blob: 'wasm-unsafe-eval'; worker-src blob:; base-uri 'none'; form-action 'none'";

/** Runs in the code worker. Python keeps one interpreter warm; each JavaScript run gets a fresh worker. Both are classic workers: module workers cannot start in an opaque origin. */
export function codeWorker() {
  const scope = self as any;
  const files: Record<string, ArrayBuffer> = {};
  let assets: any = null, python: Promise<any> | null = null;
  const MAX_OUTPUT = 4000;
  const clip = (text: string) => text.length > MAX_OUTPUT ? text.slice(0, MAX_OUTPUT) + '\n…' : text;
  const blobUrl = (text: string) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  const lastLine = (message: string) => message.trim().split('\n').filter(Boolean).pop() || 'Failed.';

  scope.fetch = async (input: any) => {
    const url = String(input && input.url ? input.url : input);
    const body = files[url.slice(url.lastIndexOf('/') + 1)];
    if (!body) throw new TypeError('No network.');
    return new Response(body.slice(0), { headers: { 'Content-Type': url.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' } });
  };

  const loadPython = async () => {
    if (!assets) throw new Error('Python is not available.');
    files['pyodide.asm.wasm'] = assets.wasm;
    files['python_stdlib.zip'] = assets.stdlib;
    // Module workers cannot start in an opaque origin, so Pyodide's module build is loaded as a classic script.
    const classicAsm = String(assets.asm).replace(/import\.meta\.url/g, '"https://pyodide.invalid/pyodide.asm.mjs"')
      .replace(/export default _createPyodideModule;?\s*$/, 'self._createPyodideModule = _createPyodideModule;');
    scope.importScripts(blobUrl(assets.loader), blobUrl(classicAsm));
    // Pyodide refuses classic workers; it needs no further scripts, so the check is answered as a module worker.
    scope.importScripts = undefined;
    const pyodide = await scope.loadPyodide({ indexURL: 'https://pyodide.invalid/', createPyodideModule: scope._createPyodideModule, lockFileContents: assets.lock,
      stdLibURL: 'https://pyodide.invalid/python_stdlib.zip', packageBaseUrl: 'https://pyodide.invalid/' });
    delete files['pyodide.asm.wasm'];
    delete files['python_stdlib.zip'];
    return pyodide;
  };

  const runPython = async (code: string, tests: { name: string; code: string }[]) => {
    python = python || loadPython();
    const pyodide = await python;
    const output: string[] = [];
    pyodide.setStdout({ batched: (line: string) => output.push(line) });
    pyodide.setStderr({ batched: (line: string) => output.push(line) });
    const globals = pyodide.globals.get('dict')();
    let error = '';
    try { pyodide.runPython(code, { globals }); } catch (failure: any) { error = lastLine(String(failure && failure.message || failure)); }
    const results = tests.map(test => {
      if (error) return { name: test.name, passed: false, message: error };
      try { pyodide.runPython(test.code, { globals }); return { name: test.name, passed: true, message: '' }; }
      catch (failure: any) { return { name: test.name, passed: false, message: lastLine(String(failure && failure.message || failure)) }; }
    });
    globals.destroy();
    return { tests: results, output: clip(output.join('\n')), error };
  };

  const runJavaScript = async (code: string, tests: { name: string; code: string }[]) => {
    const output: string[] = [];
    const show = (value: any) => typeof value === 'string' ? value : (() => { try { return JSON.stringify(value); } catch { return String(value); } })();
    scope.console = { log: (...values: any[]) => output.push(values.map(show).join(' ')), error: (...values: any[]) => output.push(values.map(show).join(' ')) };
    scope.console.warn = scope.console.info = scope.console.log;
    scope.assert = (condition: any, message?: string) => { if (!condition) throw new Error(message || 'Assertion failed.'); };
    scope.assertEqual = (actual: any, expected: any, message?: string) => {
      if (show(actual) !== show(expected)) throw new Error(message || 'Expected ' + show(expected) + ', got ' + show(actual) + '.');
    };
    const source = code + '\n;self.__imprintTests = [\n' + tests.map(test => 'async () => {\n' + test.code + '\n}').join(',\n') + '\n];\n';
    let error = '';
    try { scope.importScripts(blobUrl(source)); } catch (failure: any) { error = lastLine(String(failure && failure.message || failure)); }
    const results = [];
    for (const [index, test] of tests.entries()) {
      if (error) { results.push({ name: test.name, passed: false, message: error }); continue; }
      try { await scope.__imprintTests[index](); results.push({ name: test.name, passed: true, message: '' }); }
      catch (failure: any) { results.push({ name: test.name, passed: false, message: lastLine(String(failure && failure.message || failure)) }); }
    }
    return { tests: results, output: clip(output.join('\n')), error };
  };

  scope.onmessage = async (event: any) => {
    const message = event.data || {};
    if (message.type === 'assets') { assets = message.assets; return; }
    if (message.type === 'warm') { python = python || loadPython(); python.then(() => scope.postMessage({ type: 'warm', ok: true }), (failure: any) => {
      python = null;
      scope.postMessage({ type: 'warm', ok: false, error: lastLine(String(failure && failure.message || failure)) });
    }); return; }
    if (message.type !== 'run') return;
    try {
      const result = message.language === 'python' ? await runPython(message.code, message.tests) : await runJavaScript(message.code, message.tests);
      scope.postMessage({ type: 'result', id: message.id, ok: true, ...result });
    } catch (failure: any) {
      scope.postMessage({ type: 'result', id: message.id, ok: false, tests: [], output: '', error: lastLine(String(failure && failure.message || failure)) });
    }
  };
}

/** Runs in the sealed frame's document: relays the host's port to a worker and enforces the time limit. */
export function codeFrameShim(payload: { worker: string }) {
  type Language = 'python' | 'javascript';
  let port: MessagePort | null = null, assets: any = null;
  const workers: Record<Language, Worker | null> = { python: null, javascript: null };
  let running: { id: number; language: Language; timer: number } | null = null;
  const toHost = (message: any) => { if (port) port.postMessage(message); };
  const stop = (language: Language) => { workers[language]?.terminate(); workers[language] = null; };
  const finish = (message: any) => {
    if (!running || message.id !== running.id) return;
    const { language, timer } = running;
    clearTimeout(timer);
    running = null;
    toHost(message);
    if (language === 'javascript') stop(language);
  };
  const spawn = (language: Language) => {
    const worker = new Worker(URL.createObjectURL(new Blob([payload.worker], { type: 'text/javascript' })));
    worker.onmessage = event => { const data = event.data || {}; if (data.type === 'warm') toHost({ type: 'warm', ok: !!data.ok, error: String(data.error || '') }); else finish(data); };
    worker.onerror = event => { event.preventDefault(); if (running) finish({ type: 'result', id: running.id, ok: false, tests: [], output: '', error: String(event.message || 'The runner stopped.') }); };
    if (language === 'python' && assets) worker.postMessage({ type: 'assets', assets });
    workers[language] = worker;
    return worker;
  };
  const handle = (data: any) => {
    if (!data || typeof data !== 'object') return;
    if (data.type === 'assets') {
      assets = data.assets;
      if (workers.python) workers.python.postMessage({ type: 'assets', assets });
      (workers.python || spawn('python')).postMessage({ type: 'warm' });
      return;
    }
    if (data.type !== 'run' || running) return;
    const id = data.id, language: Language = data.language === 'python' ? 'python' : 'javascript';
    running = { id, language, timer: setTimeout(() => {
      stop(language);
      finish({ type: 'result', id, ok: false, timedOut: true, tests: [], output: '', error: 'Stopped after ' + Math.round(data.timeout / 1000) + ' seconds.' });
    }, data.timeout) as unknown as number };
    (workers[language] || spawn(language)).postMessage({ type: 'run', id, language, code: String(data.code), tests: data.tests });
  };
  window.addEventListener('message', event => {
    if (port || event.source !== window.parent || !event.ports[0]) return;
    port = event.ports[0];
    port.onmessage = message => handle(message.data);
    toHost({ type: 'ready' });
  });
}

const helpers = 'var __name = function (target) { return target; };';

export function codeFrameDocument() {
  const worker = `${helpers}\n(${codeWorker.toString()})();\n`;
  const payload = JSON.stringify({ worker }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CODE_FRAME_CSP}"></head>`
    + `<body><script>${helpers}\n(${codeFrameShim.toString()})(${payload});</script></body></html>`;
}

/** A sandbox block runs as a one-block plugin in the plugin sandbox: its script gets a surface to draw on and submit() for its result. */
export function sandboxPluginCode(script: string) {
  return `const { h } = require('imprint-plugin');
module.exports = { activate(imprint) { imprint.blocks.add('sandbox', async (source, surface) => {
  let state = null;
  try { state = source ? JSON.parse(source) : null; } catch { state = null; }
  const submit = value => imprint.data.save(value);
  await (async (surface, h, state, submit) => {
${script}
  })(surface, h, state, submit);
}); } };`;
}
