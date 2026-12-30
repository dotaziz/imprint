import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serverRuntime } from '../desktop/server-runtime.mjs';

const env = { HOME: '/home/someone', ELECTRON_RUN_AS_NODE: '1' };

test('an installed Linux copy runs its server with its own Node, not Electron', () => {
  assert.deepEqual(serverRuntime({ platform: 'linux', packaged: true, resourcesPath: '/opt/Imprint/resources', electron: '/opt/Imprint/imprint', env, exists: () => true }),
    { command: '/opt/Imprint/resources/node/node', env: { HOME: '/home/someone' } });
});

test('a development copy on Linux needs a recent Node, and says so when it falls back', t => {
  const warn = t.mock.method(console, 'warn', () => undefined);
  const options = { platform: 'linux', packaged: false, resourcesPath: '', electron: '/electron', env, exists: () => true, find: () => '/usr/bin/node' };
  assert.equal(serverRuntime({ ...options, works: () => true }).command, '/usr/bin/node');
  assert.deepEqual(serverRuntime({ ...options, works: () => false }), { command: '/electron', env });
  assert.equal(warn.mock.callCount(), 1);
});

test('macOS and Windows keep using Electron', () => {
  for (const platform of ['darwin', 'win32'] as const)
    assert.deepEqual(serverRuntime({ platform, packaged: true, resourcesPath: '/x', electron: '/electron', env: {} }), { command: '/electron', env: { ELECTRON_RUN_AS_NODE: '1' } });
});
