import { type ApplicationConfig, ErrorHandler, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core';
import { APP_BASE_HREF } from '@angular/common';
import { provideHttpClient, withFetch } from '@angular/common/http';
import { provideRouter, withComponentInputBinding, withInMemoryScrolling } from '@angular/router';
import { provideAngularSplitOptions } from 'angular-split';
import { routes } from './app.routes';
import { ProblemHandler } from '../lib/problem-handler';
import { featureProviders } from './feature-registry';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: ErrorHandler, useClass: ProblemHandler },
    provideZonelessChangeDetection(),
    // Scroll restoration is manual (injectPageScroll), as in React.
    provideRouter(routes, withComponentInputBinding(), withInMemoryScrolling({ scrollPositionRestoration: 'disabled' })),
    provideHttpClient(withFetch()),
    // index.html has no <base> because the server's CSP sets base-uri 'none'; angular.json's deployUrl makes its script URLs absolute.
    { provide: APP_BASE_HREF, useValue: '/' },
    // ResizableHandle was a 1px separator with a wider hit area (ui.css styles the gutter).
    provideAngularSplitOptions({ gutterSize: 1, unit: 'percent' }),
    ...featureProviders,
  ],
};
