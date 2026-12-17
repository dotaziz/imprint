import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

/**
 * Imprint thinks through the learner's own Claude Code or Codex. A window opened from a launcher, a login item or a
 * scheduler often has a shorter PATH than a terminal, so the usual install folders are searched as well.
 */

export const ASSISTANTS = [
  { id: 'claude', name: 'Claude Code', binary: 'claude', serverVariable: 'CLAUDE_CODE_BIN' },
  { id: 'codex', name: 'Codex', binary: 'codex', serverVariable: 'CODEX_BIN' },
];

export function searchFolders({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  const fromPath = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : delimiter).filter(Boolean);
  const usual = platform === 'win32'
    ? [env.APPDATA && join(env.APPDATA, 'npm'), env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'claude'), join(home, '.local', 'bin'), join(home, '.claude', 'local')]
    : [join(home, '.local', 'bin'), join(home, '.claude', 'local'), join(home, '.npm-global', 'bin'), join(home, '.bun', 'bin'), join(home, '.volta', 'bin'),
      '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin'];
  return [...new Set([...fromPath, ...usual.filter(Boolean)])];
}

/** The full path of an installed command, or null. */
export function findCommand(binary, { env = process.env, platform = process.platform, home = homedir(), exists = existsSync } = {}) {
  const names = platform === 'win32' ? [`${binary}.exe`, `${binary}.cmd`] : [binary];
  for (const folder of searchFolders({ env, platform, home })) for (const name of names) {
    const path = join(folder, name);
    if (exists(path)) return path;
  }
  return null;
}

/** Each assistant with where it is installed; an explicit server variable wins. */
export function findAssistants(options = {}) {
  const env = options.env ?? process.env;
  return ASSISTANTS.map(assistant => ({ ...assistant, path: env[assistant.serverVariable] || findCommand(assistant.binary, options) }));
}

/** PATH with the assistants' own folders and the usual ones added, so an npm-installed Codex finds Node. */
export function assistantPath(found, options = {}) {
  const platform = options.platform ?? process.platform;
  const folders = [...found.filter(a => a.path).map(a => dirname(a.path)), ...searchFolders(options)];
  return [...new Set(folders)].join(platform === 'win32' ? ';' : delimiter);
}

/** What the server is told: where each assistant lives, and Codex as the default when it is the only one ready. */
export function assistantEnv(found, env = process.env, options = {}) {
  const result = Object.fromEntries(found.filter(a => a.path).map(a => [a.serverVariable, a.path]));
  if (found.some(a => a.path)) result.PATH = assistantPath(found, { env, ...options });
  const usable = found.filter(a => a.path && a.state !== 'signedOut' && a.state !== 'apiKey').map(a => a.id);
  if (!env.IMPRINT_MAIN_PROVIDER && usable.length === 1 && usable[0] === 'codex') result.IMPRINT_MAIN_PROVIDER = 'codex';
  return result;
}

// Sign-in. Both commands read local credentials only: no request is made and no usage is spent.

/** Claude Code's `auth status` JSON. Only these fields are read; the account's name and email are not. */
export function claudeSignIn(stdout) {
  try {
    const status = JSON.parse(stdout);
    if (status.loggedIn !== true) return { state: 'signedOut' };
    return { state: 'ready', plan: typeof status.subscriptionType === 'string' ? status.subscriptionType : null, method: status.authMethod ?? null };
  } catch {
    return { state: 'unknown' };
  }
}

/** Imprint runs Codex with ChatGPT sign-in only, so an API-key login does not count. */
export function codexSignIn(output, exitCode) {
  if (/logged in using chatgpt/i.test(output)) return { state: 'ready' };
  if (/api key/i.test(output) && exitCode === 0) return { state: 'apiKey' };
  if (/not logged in/i.test(output) || exitCode !== 0) return { state: 'signedOut' };
  return { state: 'unknown' };
}

const SIGN_IN_COMMANDS = {
  claude: ['auth', 'status'],
  // Unquoted: a Windows shell would mangle the quotes, and Codex reads a bare word as a string.
  codex: ['-c', 'cli_auth_credentials_store=file', 'login', 'status'],
};

function run(file, args, env) {
  return new Promise(resolve => {
    // A .cmd shim on Windows needs a shell to start.
    execFile(file, args, { env, timeout: 10_000, windowsHide: true, shell: /\.cmd$/i.test(file) }, (error, stdout, stderr) => {
      resolve({ output: `${stdout ?? ''}${stderr ?? ''}`, code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, failed: Boolean(error && typeof error.code !== 'number') });
    });
  });
}

/** Each found assistant with whether it is signed in: ready, signedOut, apiKey (Codex), unknown (the check itself failed) or missing. */
export async function checkAssistants(found, env = process.env) {
  const runEnv = { ...env, PATH: assistantPath(found, { env }) };
  return Promise.all(found.map(async assistant => {
    if (!assistant.path) return { ...assistant, state: 'missing' };
    const result = await run(assistant.path, SIGN_IN_COMMANDS[assistant.id], runEnv);
    if (result.failed) return { ...assistant, state: 'unknown' };
    return { ...assistant, ...(assistant.id === 'claude' ? claudeSignIn(result.output) : codexSignIn(result.output, result.code)) };
  }));
}

/** Whether Imprint can open straight away: one assistant signed in, or one whose sign-in could not be checked. */
export const anyUsable = checked => checked.some(a => a.state === 'ready' || a.state === 'unknown');
