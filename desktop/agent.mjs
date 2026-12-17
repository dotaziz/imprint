import { app, BrowserWindow, Menu, Notification, Tray, nativeImage } from 'electron';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const NOTIFICATIONS_MS = 30_000;
const PREFERENCES_MS = 60_000;
const shown = new Set();

async function getJson(url, init) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`${response.status} from ${new URL(url).pathname}`);
  return response.json();
}

/** Check-ins from the agent: one notification per batch, naming only the area and the count. The first surface to claim a batch shows it. */
export function watchCheckIns(origin, open) {
  const poll = async () => {
    if (!Notification.isSupported()) return;
    try {
      for (const notice of await getJson(`${origin}/api/agent/notifications`)) {
        const { claimed } = await getJson(`${origin}/api/agent/notifications/${encodeURIComponent(notice.id)}/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        if (!claimed) continue;
        const notification = new Notification({ title: notice.title, body: notice.body });
        shown.add(notification);
        notification.on('click', () => { shown.delete(notification); open(notice.path); });
        notification.on('close', () => shown.delete(notification));
        notification.show();
      }
    } catch (error) {
      console.warn('Imprint check-ins:', error instanceof Error ? error.message : error);
    }
  };
  void poll();
  return setInterval(poll, NOTIFICATIONS_MS);
}

/**
 * Tells the learner, once per pause, that their AI plan is spent and Imprint will carry on by itself; and once more when it has.
 * What was announced is remembered on disk, so a restart does not say it twice.
 */
export function watchAiPause(origin, open, statePath) {
  const read = () => { try { return JSON.parse(readFileSync(statePath, 'utf8')); } catch { return {}; } };
  const save = state => { try { mkdirSync(dirname(statePath), { recursive: true }); writeFileSync(statePath, JSON.stringify(state)); } catch { /* best effort */ } };
  const notify = (title, body) => {
    const notification = new Notification({ title, body });
    shown.add(notification);
    notification.on('click', () => { shown.delete(notification); open(); });
    notification.on('close', () => shown.delete(notification));
    notification.show();
  };
  const poll = async () => {
    if (!Notification.isSupported()) return;
    try {
      const { pause, resumed } = await getJson(`${origin}/api/ai-pause`);
      const state = read();
      if (pause && state.announced !== pause.id) {
        notify(pause.kind === 'billing' ? 'Imprint is paused: no active AI plan' : 'Imprint is paused: AI usage limit reached', pause.message);
        save({ ...state, announced: pause.id });
      } else if (!pause && resumed && state.announced === resumed.pauseId && state.finished !== resumed.pauseId) {
        notify('Imprint is back', resumed.count ? `Your AI plan is working again. Imprint restarted ${resumed.count === 1 ? '1 saved piece' : `${resumed.count} saved pieces`} of work.` : 'Your AI plan is working again.');
        save({ ...state, finished: resumed.pauseId });
      }
    } catch (error) {
      console.warn('Imprint AI pause:', error instanceof Error ? error.message : error);
    }
  };
  void poll();
  return setInterval(poll, NOTIFICATIONS_MS);
}

const quoteExec = value => /[\s"'\\`$]/.test(value) ? `"${value.replace(/(["`$\\])/g, '\\$1')}"` : value;

function linuxAutostart(enabled, command) {
  const file = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'autostart', 'imprint.desktop');
  const entry = `[Desktop Entry]\nType=Application\nName=Imprint\nExec=${command.map(quoteExec).join(' ')}\nX-GNOME-Autostart-enabled=true\n`;
  if (!enabled) { if (existsSync(file)) rmSync(file); return; }
  if (existsSync(file) && readFileSync(file, 'utf8') === entry) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, entry);
}

/** Launch at login follows the learner's preference on the server; Imprint then starts in the tray. */
export function followLoginItem(origin, root) {
  const apply = async () => {
    try {
      const { launchAtLogin } = await getJson(`${origin}/api/preferences`);
      if (typeof launchAtLogin !== 'boolean') return;
      const args = app.isPackaged ? ['--hidden'] : [root, '--hidden'];
      if (process.platform === 'linux') linuxAutostart(launchAtLogin, [process.env.APPIMAGE || process.execPath, ...args]);
      else if (app.getLoginItemSettings({ args }).openAtLogin !== launchAtLogin) app.setLoginItemSettings({ openAtLogin: launchAtLogin, args });
    } catch (error) {
      console.warn('Imprint login item:', error instanceof Error ? error.message : error);
    }
  };
  void apply();
  return setInterval(apply, PREFERENCES_MS);
}

/** The favicon, drawn once offscreen: Electron cannot read SVG directly. */
async function trayImage(root) {
  const svg = readFileSync(join(root, 'dist', 'favicon.svg')).toString('base64');
  const size = 64;
  const view = new BrowserWindow({ show: false, width: size, height: size, frame: false, transparent: true, webPreferences: { offscreen: true, sandbox: true } });
  try {
    const painted = new Promise(resolve => {
      view.webContents.on('paint', (_event, _dirty, image) => { if (!image.isEmpty()) resolve(image); });
      setTimeout(() => resolve(nativeImage.createEmpty()), 3000);
    });
    await view.loadURL('data:text/html,' + encodeURIComponent(`<body style="margin:0;background:transparent"><img src="data:image/svg+xml;base64,${svg}" width="${size}" height="${size}"></body>`));
    return (await painted).resize({ width: 32, height: 32, quality: 'best' });
  } finally { view.destroy(); }
}

export async function createTray(root, { open, quit }) {
  const tray = new Tray(await trayImage(root));
  tray.setToolTip('Imprint');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Imprint', click: () => open() }, { type: 'separator' }, { label: 'Quit Imprint', click: quit }]));
  tray.on('click', () => open());
  return tray;
}
