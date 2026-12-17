import { bootstrapApplication } from '@angular/platform-browser';
import { AppComponent } from './app/app.component';
import { appConfig } from './app/app.config';
import { appStorage } from './storage';

// Retire the exploratory palette preference and its temporary deep link.
try { appStorage.removeItem('imprint:palette'); } catch { /* Storage can be unavailable. */ }
if (window.location.hash === '#appearance')
  window.history.replaceState(null, '', window.location.pathname + window.location.search);

bootstrapApplication(AppComponent, appConfig).catch((error: unknown) => console.error(error));
