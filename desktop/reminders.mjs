import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

/**
 * The operating system wakes Imprint for its next check-in, so questions arrive even when Imprint is not running.
 * The server works out when (GET /api/agent/next-reminder); these templates turn that instant into one entry Imprint owns:
 * a systemd user timer (or a crontab line) on Linux, a launchd agent on macOS, a scheduled task on Windows.
 * The entry starts Imprint hidden in the tray, which then shows the check-in as it always does, and the next time is written.
 */

const execFileAsync = promisify(execFile);
const REMINDERS_MS = 60_000;
/** Bumped when a template changes, so entries written by an older Imprint are rewritten. */
const TEMPLATE_VERSION = 2;
export const MARKER = 'imprint-reminder';
export const LAUNCHD_LABEL = 'dev.imprint.reminder';
export const WINDOWS_TASK = 'Imprint reminder';
/** Variables a cron job lacks and a desktop notification needs. */
const SESSION_VARIABLES = ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'];

const pad = n => String(n).padStart(2, '0');

/** An instant on this machine's own clock, which is the clock every scheduler reads. */
export function wallClock(at) {
  const d = new Date(at);
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes() };
}

// Quoting for each format the command is written into.
const systemdQuote = value => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
const shellQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const powershellQuote = value => `'${String(value).replace(/'/g, "''")}'`;
const windowsArgument = value => /[\s"]/.test(value) ? `"${String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"` : String(value);

/** Linux: a one-shot user timer. Persistent fires it at the next login when the machine was off at that time. */
export function systemdUnits({ at, command, env = {} }) {
  const t = wallClock(at);
  const service = [
    '[Unit]', 'Description=Imprint check-in', '',
    '[Service]', 'Type=exec',
    ...Object.entries(env).map(([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}`),
    `ExecStart=${command.map(systemdQuote).join(' ')}`, '',
  ].join('\n');
  const timer = [
    '[Unit]', 'Description=Wake Imprint for its next check-in', '',
    '[Timer]', `OnCalendar=${t.year}-${pad(t.month)}-${pad(t.day)} ${pad(t.hour)}:${pad(t.minute)}:00`, 'Persistent=true', 'AccuracySec=30s', '',
    '[Install]', 'WantedBy=timers.target', '',
  ].join('\n');
  return { service, timer };
}

/** Linux without systemd: one crontab line, marked so it can be found and replaced. Cron has no year; the line is rewritten before it could repeat. */
export function crontabLine({ at, command, env = {} }) {
  const t = wallClock(at);
  const variables = Object.entries(env).map(([key, value]) => `${key}=${shellQuote(value)}`);
  // An unescaped % ends a cron command.
  const line = [...variables, ...command.map(shellQuote)].join(' ').replace(/%/g, '\\%');
  return `${t.minute} ${t.hour} ${t.day} ${t.month} * ${line} # ${MARKER}`;
}

/** The crontab with Imprint's line replaced, or removed when line is null. */
export function withCrontabLine(current, line) {
  const kept = current.split('\n').filter(l => l.trim() && !l.includes(`# ${MARKER}`));
  return [...kept, ...(line ? [line] : [])].join('\n') + '\n';
}

/** macOS: a launch agent that runs once on that date. Without a year it would repeat a year later; it is rewritten long before. */
export function launchdPlist({ at, command, env = {} }) {
  const t = wallClock(at);
  const entry = (key, value) => `\t\t<key>${xml(key)}</key>\n\t\t<integer>${value}</integer>`;
  const environment = Object.keys(env).length
    ? `\t<key>EnvironmentVariables</key>\n\t<dict>\n${Object.entries(env).map(([k, v]) => `\t\t<key>${xml(k)}</key>\n\t\t<string>${xml(v)}</string>`).join('\n')}\n\t</dict>\n`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${LAUNCHD_LABEL}</string>
\t<key>ProgramArguments</key>
\t<array>
${command.map(arg => `\t\t<string>${xml(arg)}</string>`).join('\n')}
\t</array>
${environment}\t<key>StartCalendarInterval</key>
\t<dict>
${[entry('Month', t.month), entry('Day', t.day), entry('Hour', t.hour), entry('Minute', t.minute)].join('\n')}
\t</dict>
</dict>
</plist>
`;
}

/** Windows: a one-time scheduled task. The time is written as ISO, which PowerShell reads the same in every locale. */
export function windowsScript({ at, command }) {
  const t = wallClock(at);
  const when = `${t.year}-${pad(t.month)}-${pad(t.day)}T${pad(t.hour)}:${pad(t.minute)}:00`;
  const [program, ...args] = command;
  return [
    `$action = New-ScheduledTaskAction -Execute ${powershellQuote(program)}${args.length ? ` -Argument ${powershellQuote(args.map(windowsArgument).join(' '))}` : ''}`,
    `$trigger = New-ScheduledTaskTrigger -Once -At ([datetime]${powershellQuote(when)})`,
    '$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries',
    `Register-ScheduledTask -TaskName ${powershellQuote(WINDOWS_TASK)} -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null`,
  ].join('; ');
}
export const windowsRemoveScript = () => `Unregister-ScheduledTask -TaskName ${powershellQuote(WINDOWS_TASK)} -Confirm:$false -ErrorAction SilentlyContinue`;

// Applying a plan to this machine.

const systemdDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user');
const launchAgentPath = () => join(homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);

function writeWithInput(file, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let error = '';
    child.stderr.on('data', chunk => { error += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(error.trim() || `${file} exited with ${code}`)));
    child.stdin.end(input);
  });
}

async function hasSystemd() {
  try { await execFileAsync('systemctl', ['--user', 'show-environment']); return true; } catch { return false; }
}

/** The desktop session a scheduler started from outside it needs, to show a window and a notification. */
const sessionEnv = () => Object.fromEntries(SESSION_VARIABLES.flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));

async function applyLinux(plan) {
  if (plan) plan = { ...plan, env: { ...sessionEnv(), ...plan.env } };
  if (await hasSystemd()) {
    const dir = systemdDir(), timer = join(dir, `${MARKER}.timer`), service = join(dir, `${MARKER}.service`);
    if (!plan) {
      await execFileAsync('systemctl', ['--user', 'disable', '--now', `${MARKER}.timer`]).catch(() => undefined);
      for (const file of [timer, service]) if (existsSync(file)) rmSync(file);
      await execFileAsync('systemctl', ['--user', 'daemon-reload']);
      return 'systemd';
    }
    const units = systemdUnits(plan);
    mkdirSync(dir, { recursive: true });
    writeFileSync(service, units.service);
    writeFileSync(timer, units.timer);
    await execFileAsync('systemctl', ['--user', 'daemon-reload']);
    await execFileAsync('systemctl', ['--user', 'enable', `${MARKER}.timer`]);
    await execFileAsync('systemctl', ['--user', 'restart', `${MARKER}.timer`]);
    return 'systemd';
  }
  const current = await execFileAsync('crontab', ['-l']).then(r => r.stdout, () => '');
  await writeWithInput('crontab', ['-'], withCrontabLine(current, plan ? crontabLine(plan) : null));
  return 'crontab';
}

async function applyMac(plan) {
  const path = launchAgentPath(), domain = `gui/${userInfo().uid}`;
  await execFileAsync('launchctl', ['bootout', `${domain}/${LAUNCHD_LABEL}`]).catch(() => undefined);
  if (!plan) { if (existsSync(path)) rmSync(path); return 'launchd'; }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, launchdPlist(plan));
  await execFileAsync('launchctl', ['bootstrap', domain, path]);
  return 'launchd';
}

async function applyWindows(plan) {
  await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', plan ? windowsScript(plan) : windowsRemoveScript()], { windowsHide: true });
  return 'task scheduler';
}

/** Writes Imprint's one entry for this instant, or removes it when at is null. */
export function applyReminder(at, { command, env = {}, platform = process.platform }) {
  const plan = at ? { at, command, env } : null;
  if (platform === 'linux') return applyLinux(plan);
  if (platform === 'darwin') return applyMac(plan);
  if (platform === 'win32') return applyWindows(plan);
  return Promise.resolve('unsupported');
}

/** Keeps the operating system's entry on the server's next check-in. The last one written is remembered, so nothing is rewritten when it has not moved. */
export function followReminders(origin, { command, env, statePath }) {
  const readState = () => { try { return JSON.parse(readFileSync(statePath, 'utf8')); } catch { return null; } };
  const key = at => JSON.stringify({ at, command, env, version: TEMPLATE_VERSION });
  const sync = async () => {
    try {
      const response = await fetch(`${origin}/api/agent/next-reminder`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`${response.status} from /api/agent/next-reminder`);
      const { at } = await response.json();
      if (readState()?.key === key(at)) return;
      const via = await applyReminder(at, { command, env });
      mkdirSync(dirname(statePath), { recursive: true });
      writeFileSync(statePath, JSON.stringify({ key: key(at), at, via }));
    } catch (error) {
      console.warn('Imprint reminders:', error instanceof Error ? error.message : error);
    }
  };
  void sync();
  return setInterval(sync, REMINDERS_MS);
}
