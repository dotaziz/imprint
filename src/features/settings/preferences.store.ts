import { computed, inject, Injectable, signal } from '@angular/core';
import { applyPatch, defaultPreferences, type Preferences, type PreferencesPatch } from '../../../shared/preferences';
import { errorText, requestJson } from '../../lib/api';

export type { PreferencesPatch };
type Snapshot = { preferences: Preferences; loaded: boolean; error: string };

const route = '/api/preferences';
// Module-level so loadPreferences works outside DI (notifications) and every screen shares one copy.
const snapshot = signal<Snapshot>({ preferences: defaultPreferences, loaded: false, error: '' });
let loading: Promise<Preferences> | null = null;
const publish = (next: Partial<Snapshot>) => snapshot.update(current => ({ ...current, ...next }));

/** The learner's server-side preferences, fetched once and shared by every screen. */
export function loadPreferences(): Promise<Preferences> {
  const current = snapshot();
  if (current.loaded) return Promise.resolve(current.preferences);
  loading ??= requestJson<Preferences>(route, { cache: 'no-store' }, { timeoutMs: 15_000 })
    .then(value => { const preferences = { ...defaultPreferences, ...value }; publish({ preferences, loaded: true, error: '' }); return preferences; },
      failure => { publish({ error: errorText(failure) }); throw failure; })
    .finally(() => { loading = null; });
  return loading;
}

/**
 * usePreferences: `preferences`, `loaded`, `error` signals and `update(patch)`. Defaults until the server answers;
 * the first injection starts the load.
 */
@Injectable({ providedIn: 'root' })
export class PreferencesStore {
  readonly preferences = computed(() => snapshot().preferences);
  readonly loaded = computed(() => snapshot().loaded);
  readonly error = computed(() => snapshot().error);

  constructor() {
    this.ensureLoaded();
  }

  /** Retries the load if an earlier one failed (React retried on every mount). */
  ensureLoaded() {
    if (!snapshot().loaded) loadPreferences().catch(() => undefined);
  }

  /** Applies at once everywhere, and rolls back if the server refuses. Resolves whether it saved. */
  async update(patch: PreferencesPatch): Promise<boolean> {
    const saved = snapshot().preferences;
    publish({ preferences: applyPatch(saved, patch), error: '' });
    try {
      const value = await requestJson<Preferences>(route, { method: 'PATCH', body: JSON.stringify(patch) }, { timeoutMs: 15_000, fallbackError: 'Could not save this setting.' });
      publish({ preferences: { ...defaultPreferences, ...value } });
      return true;
    } catch (failure) {
      publish({ preferences: saved, error: errorText(failure) });
      return false;
    }
  }
}

/** The store, retrying the load like each React usePreferences mount did. Call in an injection context. */
export function injectPreferences(): PreferencesStore {
  const store = inject(PreferencesStore);
  store.ensureLoaded();
  return store;
}
