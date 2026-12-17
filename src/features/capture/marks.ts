import type { PageRegion } from '../../../shared/answers';

export type Pin = { number: number; region: PageRegion };

export const pinsOn = (marks: { region?: PageRegion }[], photo: number): Pin[] =>
  marks.flatMap((mark, index) => mark.region?.photo === photo ? [{ number: index + 1, region: mark.region }] : []);

export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/**
 * usePlayers: plays a recording from a moment, for the timestamps beside each error. Hand the result to
 * `<app-spoken-answers [players]>`, which registers its audio elements. No injection context needed.
 */
export function createPlayers() {
  const players: (HTMLAudioElement | null)[] = [];
  return {
    register: (index: number) => (node: HTMLAudioElement | null) => { players[index] = node; },
    play(recording: number, seconds: number) {
      const player = players[recording];
      if (!player) return;
      player.currentTime = seconds;
      void player.play().catch(() => undefined);
    },
  };
}
/** Same as createPlayers, named for the React hook. */
export const injectPlayers = createPlayers;
export type Players = ReturnType<typeof createPlayers>;
