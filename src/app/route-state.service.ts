import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import { readRoute } from './routes';

export type AppLocation = {
  pathname: string;
  search: string;
  hash: string;
  /** Changes on every navigation, including replace (react-router's location.key). */
  key: string;
  /** The history entry's index (router page id), stable across back/forward. */
  index: number;
};
export type NavigationType = 'push' | 'pop' | 'replace';

const pageIndex = () => Number((window.history.state as { ɵrouterPageId?: number } | null)?.ɵrouterPageId ?? 0);

function locationOf(url: string, key: string): AppLocation {
  const parsed = new URL(url, window.location.origin);
  return { pathname: parsed.pathname, search: parsed.search, hash: parsed.hash, key, index: pageIndex() };
}

/** The current URL as signals (replaces react-router's useLocation / useNavigationType), and the parsed AppRoute. */
@Injectable({ providedIn: 'root' })
export class RouteState {
  private readonly router = inject(Router);
  private readonly current = signal<AppLocation>(locationOf(window.location.pathname + window.location.search + window.location.hash, 'default'));
  private readonly type = signal<NavigationType>('pop');
  private pendingType: NavigationType = 'push';

  readonly location = this.current.asReadonly();
  readonly navigationType = this.type.asReadonly();
  readonly route = computed(() => readRoute(this.current().pathname, this.current().search));

  constructor() {
    const events = this.router.events.subscribe(event => {
      if (event instanceof NavigationStart) {
        this.pendingType = event.navigationTrigger === 'popstate' ? 'pop'
          : this.router.currentNavigation()?.extras.replaceUrl ? 'replace' : 'push';
      } else if (event instanceof NavigationEnd) {
        // The browser URL is written before NavigationEnd, so the history entry's page id is current here.
        this.type.set(this.pendingType);
        this.current.set(locationOf(event.urlAfterRedirects, String(event.id)));
      }
    });
    inject(DestroyRef).onDestroy(() => events.unsubscribe());
  }
}
