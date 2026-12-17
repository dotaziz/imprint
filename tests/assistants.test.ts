import assert from 'node:assert/strict';
import { test } from 'node:test';
import { anyUsable, assistantEnv, claudeSignIn, codexSignIn, findAssistants, findCommand } from '../desktop/assistants.mjs';

const only = (...paths: string[]) => (path: string) => paths.includes(path);

test('assistants: found on PATH, or in the usual install folders a launcher PATH leaves out', () => {
  const env = { PATH: '/usr/bin:/opt/tools' };
  assert.equal(findCommand('codex', { env, platform: 'linux', home: '/home/a', exists: only('/opt/tools/codex') }), '/opt/tools/codex');
  assert.equal(findCommand('claude', { env, platform: 'linux', home: '/home/a', exists: only('/home/a/.local/bin/claude') }), '/home/a/.local/bin/claude');
  assert.equal(findCommand('codex', { env, platform: 'darwin', home: '/Users/a', exists: only('/opt/homebrew/bin/codex') }), '/opt/homebrew/bin/codex');
  assert.equal(findCommand('codex', { env: { Path: 'C:\\Windows', APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, platform: 'win32', home: 'C:\\Users\\a', exists: path => path.endsWith('npm/codex.cmd') || path.endsWith('npm\\codex.cmd') }) !== null, true);
  assert.equal(findCommand('claude', { env, platform: 'linux', home: '/home/a', exists: () => false }), null);
});

test('assistants: the server is told where each lives, and defaults to Codex only when it is the only one', () => {
  const none = findAssistants({ env: { PATH: '' }, platform: 'linux', home: '/h', exists: () => false });
  assert.deepEqual(none.map(a => a.path), [null, null]);
  assert.deepEqual(assistantEnv(none, {}), {});
  const strip = ({ PATH, ...rest }: Record<string, string>) => (assert.ok(PATH), rest);
  const codexOnly = findAssistants({ env: { PATH: '/bin' }, platform: 'linux', home: '/h', exists: only('/bin/codex') });
  assert.deepEqual(strip(assistantEnv(codexOnly, {})), { CODEX_BIN: '/bin/codex', IMPRINT_MAIN_PROVIDER: 'codex' });
  assert.deepEqual(strip(assistantEnv(codexOnly, { IMPRINT_MAIN_PROVIDER: 'claude' })), { CODEX_BIN: '/bin/codex' });
  const both = findAssistants({ env: { PATH: '/bin' }, platform: 'linux', home: '/h', exists: only('/bin/codex', '/bin/claude') });
  assert.deepEqual(strip(assistantEnv(both, {})), { CLAUDE_CODE_BIN: '/bin/claude', CODEX_BIN: '/bin/codex' });
  // Claude installed but signed out, Codex ready: Codex becomes the default.
  const mixed = both.map(a => ({ ...a, state: a.id === 'claude' ? 'signedOut' : 'ready' }));
  assert.equal(assistantEnv(mixed, {}).IMPRINT_MAIN_PROVIDER, 'codex');
  // The found folder comes first on the server's PATH, so an npm-installed Codex finds Node beside it.
  assert.match(assistantEnv(codexOnly, {}, { platform: 'linux', home: '/h' }).PATH, /^\/bin:/);
  const pinned = findAssistants({ env: { PATH: '', CLAUDE_CODE_BIN: '/custom/claude' }, platform: 'linux', home: '/h', exists: () => false });
  assert.equal(pinned[0].path, '/custom/claude');
});

test("sign-in: read from each tool's local status, never its account details", () => {
  assert.deepEqual(claudeSignIn(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'someone@example.com' })), { state: 'ready', plan: 'max', method: 'claude.ai' });
  assert.deepEqual(claudeSignIn(JSON.stringify({ loggedIn: false })), { state: 'signedOut' });
  assert.deepEqual(claudeSignIn('error: unknown command auth'), { state: 'unknown' });
  assert.deepEqual(codexSignIn('Logged in using ChatGPT\n', 0), { state: 'ready' });
  assert.deepEqual(codexSignIn('Logged in using an API key - sk-***\n', 0), { state: 'apiKey' });
  assert.deepEqual(codexSignIn('Not logged in\n', 1), { state: 'signedOut' });
  assert.equal(anyUsable([{ state: 'signedOut' }, { state: 'apiKey' }, { state: 'missing' }]), false);
  assert.equal(anyUsable([{ state: 'missing' }, { state: 'unknown' }]), true);
});
