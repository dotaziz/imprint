import { computed, inject, Injectable, signal } from '@angular/core';
import { Router } from '@angular/router';
import { appStorage } from '../storage';
import { RouteState } from './route-state.service';
import { readRoute, sectionOf, sectionPaths, withoutPreview, withPreview, type Section } from './routes';

export { labels, sections, type Section, type View } from './routes';

/**
 * useNavigation as a root service: the route, view and section, `go`, per-section memory of the last place,
 * the chat focus (`?focus=`) and the chat starter text that Ask hands to the conversation composer.
 */
@Injectable({ providedIn: 'root' })
export class NavigationService {
  private readonly router = inject(Router);
  private readonly routeState = inject(RouteState);
  private readonly starter = signal('');

  readonly location = this.routeState.location;
  readonly route = this.routeState.route;
  readonly view = computed(() => this.route().view ?? 'home');
  readonly section = computed(() => sectionOf[this.view()]);
  readonly chatFocusId = computed(() => this.route().focusId);
  readonly chatStarter = this.starter.asReadonly();

  go(destination: string, replace = false) {
    const { pathname, search, hash } = this.location();
    const to = withPreview(destination, search);
    if (to !== pathname + search + hash) void this.router.navigateByUrl(to, { replaceUrl: replace });
  }

  sectionHref(target: Section) {
    if (target === 'home') return '/';
    const route = this.route(), { pathname, search } = this.location();
    if (route.found && route.view === target) return withoutPreview(pathname, search);
    const saved = appStorage.getItem('imprint:route:' + target);
    if (saved?.startsWith('/') && !saved.startsWith('//')) {
      const url = new URL(saved, 'http://imprint.local');
      if (readRoute(url.pathname, url.search).view === target) return saved;
    }
    return sectionPaths[target];
  }

  remember() {
    const route = this.route(), { pathname, search } = this.location();
    if (route.view) appStorage.setItem('imprint:route:' + route.view, withoutPreview(pathname, search));
  }

  setChatFocusId(id: string) {
    const query = new URLSearchParams();
    if (id) query.set('focus', id);
    this.go('/' + (query.size ? '?' + query : ''), true);
    appStorage.setItem('imprint:chatFocus', id);
  }

  setChatStarter(text: string) {
    this.starter.set(text);
  }
}
