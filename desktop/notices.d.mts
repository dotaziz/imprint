export interface NoticeText { title: string; body: string }
export function pauseNotice(pause: { provider: string; kind: 'limit' | 'billing'; until: string | null }, now?: Date): NoticeText;
export function resumedNotice(count: number): NoticeText;
