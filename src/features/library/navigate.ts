import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { withPreview } from '../../app/routes';
import { RouteState } from '../../app/route-state.service';

/** useLibraryNavigate: call in an injection context; returns `go(destination, replace?)` that keeps the preview query. */
export function injectLibraryNavigate() {
  const router = inject(Router);
  const routeState = inject(RouteState);
  return (destination: string, replace = false) =>
    router.navigateByUrl(withPreview(destination, routeState.location().search), { replaceUrl: replace });
}
