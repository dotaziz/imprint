import { appStorage } from '../../storage';
import { localDay } from '../../app/date';

const sentKey = 'imprint:notificationsSent';
const batchMs = 15 * 60 * 1000;
type Sent = { day: string; count: number; lastAt?: number };

function readSent(): Sent | null {
  try { return JSON.parse(appStorage.getItem(sentKey) || 'null'); } catch { return null; }
}

/** Waiting items that arrive together share one notification. */
export function mayNotify(now = Date.now()) {
  return now - (readSent()?.lastAt ?? 0) >= batchMs;
}

export function recordSent(now = Date.now()) {
  const sent = readSent();
  const count = sent?.day === localDay() ? sent.count : 0;
  appStorage.setItem(sentKey, JSON.stringify({ day: localDay(), count: count + 1, lastAt: now }));
}
