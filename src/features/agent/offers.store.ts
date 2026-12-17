import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import type { AgentOffer, TimeAsk } from '../../../shared/agent';
import { agentApi } from './agent-api';

const POLL_MS = 60_000;

/**
 * useOffers: what the agent raised beyond single questions and the learner has not settled yet: the week in a paragraph,
 * writing what they remember, and when a workspace's questions should come. Polls from first use (App called the hook, so it
 * is started app-wide from feature-registry's featureEffects).
 */
@Injectable({ providedIn: 'root' })
export class OffersStore {
  private readonly _offers = signal<AgentOffer[]>([]);
  private readonly _timeAsks = signal<TimeAsk[]>([]);
  readonly offers = this._offers.asReadonly();
  readonly timeAsks = this._timeAsks.asReadonly();

  constructor() {
    let live = true;
    const refresh = () => { if (live) void this.refresh(); };
    refresh();
    const timer = window.setInterval(refresh, POLL_MS);
    window.addEventListener('focus', refresh);
    inject(DestroyRef).onDestroy(() => { live = false; window.clearInterval(timer); window.removeEventListener('focus', refresh); });
  }

  refresh(): Promise<void> {
    return agentApi.current().then(value => {
      this._offers.set(value.offers);
      this._timeAsks.set(value.timeAsks ?? []);
    }, error => console.warn('Could not load offers', error));
  }
}
