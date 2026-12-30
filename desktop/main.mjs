import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, screen, session, shell } from 'electron';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTray, followLoginItem, watchAiPause, watchCheckIns } from './agent.mjs';
import { followReminders } from './reminders.mjs';
import { serverRuntime } from './server-runtime.mjs';
import { placeWindow, readWindowState, rememberWindow } from './window-state.mjs';
import { anyUsable, assistantEnv, checkAssistants, findAssistants } from './assistants.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
// An installed copy keeps clear of a development server on 3001, which it would otherwise mistake for its own.
const port = Number(process.env.PORT || (app.isPackaged ? 3917 : 3001));
const origin = `http://127.0.0.1:${port}`;
const serverEntry = join(root, 'dist-server', 'index.mjs').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
const dataDir = app.isPackaged ? app.getPath('userData') : join(root, '.local');
const windowStatePath = join(dataDir, 'window.json');
const logPath = join(dataDir, `desktop-server-${port}.log`);
const runtime = serverRuntime({ packaged: app.isPackaged, resourcesPath: process.resourcesPath });
let server;
let window;
let tray;
let quitting = false;
let serverReady = false;
let restarts = [];
let splash;
let splashShownAt = 0;
let assistants = [];
const startHidden = process.argv.includes('--hidden');
const SPLASH_MIN_MS = 1200;
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 5 * 60_000;
const desktopDir = join(root, 'desktop');
const GUIDES = {
  claude: 'https://docs.claude.com/en/docs/claude-code/setup',
  codex: 'https://github.com/openai/codex#installing-and-running-codex-cli',
};

async function healthy() {
  try {
    return (await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

function ensureBuild() {
  if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error(app.isPackaged ? 'This copy of Imprint is missing its interface. Reinstall Imprint.' : 'No build found. Run pnpm build first.');
  if (existsSync(serverEntry)) return;
  if (app.isPackaged) throw new Error('This copy of Imprint is missing its server. Reinstall Imprint.');
  try {
    execFileSync(runtime.command, [join(root, 'scripts', 'build-server.mjs')], { cwd: root, env: runtime.env, stdio: 'inherit' });
  } catch {
    throw new Error('Could not build the Imprint server. Run pnpm build:server to see why.');
  }
}

function serverEnv() {
  const env = { ...runtime.env, ...assistantEnv(assistants), PORT: String(port) };
  if (!app.isPackaged) return env;
  return {
    ...env,
    IMPRINT_DB_PATH: join(dataDir, 'imprint.sqlite'),
    IMPRINT_LEGACY_PATH: join(dataDir, 'state.json'),
    IMPRINT_WORKSPACE_PATH: join(dataDir, 'workspace'),
    // Unpacked, because plain Node cannot read inside app.asar.
    IMPRINT_DIST_PATH: join(dirname(dirname(serverEntry)), 'dist'),
  };
}

function startServer() {
  ensureBuild();
  mkdirSync(dataDir, { recursive: true });
  const log = openSync(logPath, 'a');
  server = spawn(runtime.command, [serverEntry], {
    cwd: app.isPackaged ? dataDir : root,
    env: serverEnv(),
    stdio: ['ignore', log, log, 'ipc'],
  });
  // The page says it lost the server and reconnects by itself once this one answers.
  server.once('exit', () => {
    if (!serverReady || quitting) return;
    restarts = [...restarts.filter(at => Date.now() - at < RESTART_WINDOW_MS), Date.now()];
    if (restarts.length > MAX_RESTARTS) return console.warn(`Imprint server keeps stopping. See ${logPath}.`);
    setTimeout(() => { if (!quitting) startServer(); }, 1000);
  });
}

function waitForServer(timeout = 30_000) {
  return new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(deadline);
      clearInterval(poll);
      server?.off('message', onMessage);
      server?.off('exit', onExit);
      if (error) reject(error);
      else resolve();
    };
    const onMessage = message => { if (message?.type === 'ready') finish(); };
    const onExit = () => finish(new Error(`Imprint server stopped while starting. See ${logPath}.`));
    const deadline = setTimeout(() => finish(new Error(`Imprint server did not start. See ${logPath}.`)), timeout);
    const poll = setInterval(() => void healthy().then(ok => ok && finish()), 500);
    server?.on('message', onMessage);
    server?.once('exit', onExit);
  });
}

function isLocal(url) {
  return URL.canParse(url) && new URL(url).origin === origin;
}

const pageBackground = () => (nativeTheme.shouldUseDarkColors ? '#1b1a17' : '#f3eee3');

/** The Imprint wordmark, shown while the server starts. */
function showSplash() {
  splash = new BrowserWindow({
    width: 480, height: 300, frame: false, resizable: false, movable: true, show: false, center: true,
    skipTaskbar: false, title: 'Imprint', backgroundColor: pageBackground(),
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  splash.once('ready-to-show', () => { splash?.show(); splashShownAt = Date.now(); });
  splash.on('closed', () => { splash = undefined; });
  void splash.loadFile(join(desktopDir, 'splash.html'));
}
function closeSplash() {
  if (!splash) return Promise.resolve();
  const wait = Math.max(0, SPLASH_MIN_MS - (Date.now() - splashShownAt));
  return new Promise(resolve => setTimeout(() => { splash?.close(); resolve(); }, wait));
}

/** For now Imprint thinks through Claude Code or Codex. When neither is installed and signed in, say how to set one up before opening. Resolves false when the learner closes the window instead. */
function setupAssistants() {
  return new Promise(resolve => {
    const setup = new BrowserWindow({
      width: 720, height: 760, minWidth: 560, minHeight: 560, title: 'Set up Imprint', show: false, center: true,
      autoHideMenuBar: true, backgroundColor: pageBackground(),
      webPreferences: { contextIsolation: true, sandbox: true, preload: join(desktopDir, 'setup-preload.cjs') },
    });
    let proceeding = false;
    const finish = () => {
      for (const channel of ['setup:check', 'setup:copy', 'setup:guide', 'setup:proceed']) ipcMain.removeHandler(channel);
      resolve(proceeding);
    };
    const fromSetup = event => event.sender === setup.webContents;
    ipcMain.handle('setup:check', event => {
      if (!fromSetup(event)) return [];
      return checkAssistants(findAssistants()).then(checked => {
        assistants = checked;
        return checked.map(({ id, name, path, state, plan }) => ({ id, name, installed: Boolean(path), state, plan: plan ?? null }));
      });
    });
    ipcMain.handle('setup:copy', (event, text) => { if (fromSetup(event)) clipboard.writeText(String(text)); });
    ipcMain.handle('setup:guide', (event, id) => { if (fromSetup(event) && GUIDES[id]) void shell.openExternal(GUIDES[id]); });
    ipcMain.handle('setup:proceed', event => {
      if (!fromSetup(event)) return;
      proceeding = true;
      showSplash();
      setup.destroy();
    });
    setup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    setup.webContents.on('will-navigate', event => event.preventDefault());
    setup.once('ready-to-show', () => { setup.show(); void closeSplash(); });
    setup.on('closed', finish);
    void setup.loadFile(join(desktopDir, 'setup.html'));
  });
}

function createWindow(show = true) {
  const { bounds, maximized } = placeWindow(readWindowState(windowStatePath), screen.getAllDisplays().map(display => display.workArea));
  window = new BrowserWindow({
    ...bounds,
    title: 'Imprint',
    show: false,
    // Linux docks read the window's own icon; macOS and Windows take it from the app bundle.
    ...(process.platform === 'linux' ? { icon: join(desktopDir, 'brand', 'icon.png') } : {}),
    backgroundColor: pageBackground(),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  if (maximized) window.once('show', () => window?.maximize());
  rememberWindow(window, windowStatePath);
  window.on('close', event => {
    if (quitting || !tray) return;
    event.preventDefault();
    window.hide();
  });
  window.on('closed', () => { window = undefined; });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (!isLocal(url)) shell.openExternal(url);
    return { action: isLocal(url) ? 'allow' : 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (isLocal(url)) return;
    event.preventDefault();
    shell.openExternal(url);
  });
  // Shown once the app has painted, so the splash hands over to a finished page rather than a blank one.
  if (show) window.once('ready-to-show', () => void closeSplash().then(() => window?.show()));
  window.loadURL(origin);
}

/** Shows the window, optionally at an app path such as a review a notification points to. */
function open(path) {
  if (!window) createWindow();
  if (typeof path === 'string' && /^\/(?!\/)/.test(path)) {
    const go = () => window.webContents.executeJavaScript(`history.pushState(null, '', ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent('popstate'));`).catch(() => window.loadURL(origin + path));
    if (window.webContents.isLoading()) window.webContents.once('did-finish-load', go); else void go();
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

if (!app.requestSingleInstanceLock()) app.quit();

// A reminder from the operating system starts Imprint hidden; when it is already running, that copy shows the check-in itself.
app.on('second-instance', (_event, argv) => { if (!argv.includes('--hidden')) open(); });

app.whenReady().then(async () => {
  const allowed = new Set(['media', 'clipboard-sanitized-write', 'fullscreen']);
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(isLocal(contents.getURL()) && allowed.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => {
    return isLocal(requestingOrigin) && allowed.has(permission);
  });
  if (!startHidden) showSplash();
  assistants = await checkAssistants(findAssistants());
  if (!startHidden && !anyUsable(assistants) && !(await setupAssistants())) return app.quit();
  try {
    if (!(await healthy())) startServer();
    await waitForServer();
    serverReady = true;
    createWindow(!startHidden);
    tray = await createTray(root, { open, quit: () => app.quit() }).catch(error => { console.warn('Imprint tray:', error instanceof Error ? error.message : error); return undefined; });
    if (!tray && startHidden) open();
    watchCheckIns(origin, open);
    watchAiPause(origin, open, join(dataDir, 'ai-pause.json'));
    // A demo or test copy (IMPRINT_SYSTEM_HOOKS=off) leaves the system's login item and reminder timer to the real install.
    const systemHooks = process.env.IMPRINT_SYSTEM_HOOKS !== 'off';
    if (systemHooks) followLoginItem(origin, root);
    if (systemHooks) followReminders(origin, {
      command: app.isPackaged ? [process.env.APPIMAGE || process.execPath, '--hidden'] : [process.execPath, root, '--hidden'],
      // A development copy is woken with the same data and port it runs with now.
      env: app.isPackaged ? {} : Object.fromEntries(Object.entries(process.env).filter(([key]) => key === 'PORT' || key.startsWith('IMPRINT_'))
        .map(([key, value]) => [key, key.endsWith('_PATH') && value ? resolve(root, value) : value])),
      statePath: join(dataDir, 'reminder.json'),
    });
  } catch (error) {
    splash?.close();
    dialog.showErrorBox('Imprint', error instanceof Error ? error.message : String(error));
    app.quit();
  }
});

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (!tray) app.quit(); });

app.on('will-quit', () => {
  if (server?.exitCode === null) server.kill('SIGTERM');
});
