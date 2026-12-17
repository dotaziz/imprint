import { Injectable, signal } from '@angular/core';
import { loadIdeas, mapThreshold } from './map-data';

/**
 * useMapUnlocked: the map earns its place once about ten ideas have been learned. Bound to SHELL_MAP; the frame calls
 * `check(trigger)` whenever the due count or resource count changes, as React re-ran the effect on its trigger.
 */
@Injectable({ providedIn: 'root' })
export class MapUnlockedStore {
  private readonly _unlocked = signal(false);
  readonly unlocked = this._unlocked.asReadonly();
  private last: string | undefined;
  private run = 0;

  check(trigger: string) {
    if (this._unlocked() || trigger === this.last) return;
    this.last = trigger;
    const run = ++this.run;
    loadIdeas()
      .then(ideas => { if (run === this.run) this._unlocked.set(ideas.length >= mapThreshold); })
      .catch(() => { if (run === this.run) this._unlocked.set(false); });
  }
}
