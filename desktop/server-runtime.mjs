import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findCommand } from './assistants.mjs';

const MIN_NODE = 24;

function supported(node) {
  try { return Number(/^v(\d+)/.exec(execFileSync(node, ['--version'], { encoding: 'utf8', timeout: 5000 }))?.[1]) >= MIN_NODE; } catch { return false; }
}

/**
 * What runs the server. Electron's own Node does on macOS and Windows. On Linux Electron brings the system's GLib into
 * the process, which crashes sharp (https://github.com/electron/electron/issues/46323), so an installed copy carries its
 * own Node there (scripts/bundle-linux-node.mjs) and a development copy uses the one on this computer.
 */
export function serverRuntime({ platform = process.platform, packaged, resourcesPath, electron = process.execPath, env = process.env, exists = existsSync, find = findCommand, works = supported }) {
  const { ELECTRON_RUN_AS_NODE: _own, ...plain } = env;
  if (platform === 'linux') {
    const node = packaged ? join(resourcesPath, 'node', 'node') : find('node');
    if (node && exists(node) && (packaged || works(node))) return { command: node, env: plain };
    console.warn('Imprint: no separate Node found, so the server runs inside Electron, where book covers can crash it on Linux.');
  }
  return { command: electron, env: { ...plain, ELECTRON_RUN_AS_NODE: '1' } };
}
