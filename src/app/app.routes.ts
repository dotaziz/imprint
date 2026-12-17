import type { Routes } from '@angular/router';
import { ImprintComponent } from '../imprint.component';

/**
 * Like React's single <App/> under BrowserRouter: one catch-all route renders the frame for every URL, and the frame
 * reads the URL itself (RouteState, readRoute in routes.ts). The same route config matches every navigation, so the
 * component is reused, never recreated. Feature views are lazy-loaded through feature-registry.ts, not here.
 */
export const routes: Routes = [{ path: '**', component: ImprintComponent }];
