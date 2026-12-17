import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crontabLine, launchdPlist, MARKER, systemdUnits, wallClock, windowsScript, withCrontabLine } from '../desktop/reminders.mjs';

// Built from the local clock, so every assertion reads the same wherever the test runs.
const at = new Date(2026, 11, 18, 9, 5).toISOString();
const command = ['/opt/Imprint/imprint', '--hidden'];

test('reminder templates: the next check-in becomes one entry per operating system, at the local time', () => {
  assert.deepEqual(wallClock(at), { year: 2026, month: 12, day: 18, hour: 9, minute: 5 });
  const units = systemdUnits({ at, command, env: { PORT: '3002' } });
  assert.match(units.timer, /^OnCalendar=2026-12-18 09:05:00$/m);
  assert.match(units.timer, /^Persistent=true$/m);
  assert.match(units.service, /^ExecStart="\/opt\/Imprint\/imprint" "--hidden"$/m);
  assert.match(units.service, /^Environment="PORT=3002"$/m);
  assert.equal(crontabLine({ at, command }), `5 9 18 12 * '/opt/Imprint/imprint' '--hidden' # ${MARKER}`);
  const plist = launchdPlist({ at, command });
  for (const part of ['<string>dev.imprint.reminder</string>', '<key>Month</key>\n\t\t<integer>12</integer>', '<key>Day</key>\n\t\t<integer>18</integer>', '<key>Hour</key>\n\t\t<integer>9</integer>', '<key>Minute</key>\n\t\t<integer>5</integer>', '<string>--hidden</string>'])
    assert.ok(plist.includes(part), part);
  const script = windowsScript({ at, command: ['C:\\Program Files\\Imprint\\Imprint.exe', '--hidden'] });
  assert.match(script, /-Execute 'C:\\Program Files\\Imprint\\Imprint\.exe' -Argument '--hidden'/);
  assert.match(script, /\[datetime\]'2026-12-18T09:05:00'/);
  assert.match(script, /-TaskName 'Imprint reminder'/);
});

test('reminder templates: quoting survives spaces, quotes and percent signs', () => {
  const odd = ["/home/a b/it's 100%/imprint", '--hidden'];
  assert.match(systemdUnits({ at, command: odd }).service, /^ExecStart="\/home\/a b\/it's 100%%\/imprint" "--hidden"$/m);
  assert.equal(crontabLine({ at, command: odd }), `5 9 18 12 * '/home/a b/it'\\''s 100\\%/imprint' '--hidden' # ${MARKER}`);
  assert.ok(launchdPlist({ at, command: ['/a&b/<x>'] }).includes('<string>/a&amp;b/&lt;x&gt;</string>'));
  assert.match(windowsScript({ at, command: ["C:\\it's\\imprint.exe", 'a b'] }), /-Execute 'C:\\it''s\\imprint\.exe' -Argument '"a b"'/);
});

test('the crontab keeps every other line and holds at most one Imprint line', () => {
  const mine = crontabLine({ at, command });
  const before = `0 1 * * * backup.sh\n${crontabLine({ at: new Date(2026, 0, 1).toISOString(), command })}\n`;
  assert.equal(withCrontabLine(before, mine), `0 1 * * * backup.sh\n${mine}\n`);
  assert.equal(withCrontabLine(before, null), '0 1 * * * backup.sh\n');
  assert.equal(withCrontabLine('', mine), `${mine}\n`);
});
