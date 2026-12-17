import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import type { Profile } from '../../../shared/types';
import { AppStateStore } from '../../app/app-state.store';
import { localDay } from '../../app/date';
import { errorText, post } from '../../lib/api';

/** useSettings: the profile draft and the journal export, app-wide like App's useSettings call. */
@Injectable({ providedIn: 'root' })
export class SettingsStore {
  private readonly app = inject(AppStateStore);
  private readonly _profileDraft = signal<Profile | null>(null);
  readonly profileDraft = this._profileDraft.asReadonly();
  readonly profileChanged = computed(() => {
    const state = this.app.state(), draft = this._profileDraft();
    return !!state && !!draft && (draft.sessionMinutes !== state.profile.sessionMinutes || draft.language !== state.profile.language);
  });

  constructor() {
    const profile = computed(() => this.app.state()?.profile);
    effect(() => {
      const next = profile();
      if (next) untracked(() => this._profileDraft.update(current => current || next));
    });
  }

  setProfileDraft(next: Profile | null | ((current: Profile | null) => Profile | null)) {
    this._profileDraft.set(typeof next === 'function' ? next(this._profileDraft()) : next);
  }

  async saveProfile() {
    const draft = this._profileDraft();
    if (!draft) return;
    const profile = await post<Profile>('/api/profile', { sessionMinutes: draft.sessionMinutes, language: draft.language }, 'PATCH');
    this.app.setState(current => current ? { ...current, profile } : current);
    this._profileDraft.set(profile);
  }

  async updateProfile(patch: Partial<Pick<Profile, 'sessionMinutes' | 'language'>>) {
    const profile = await post<Profile>('/api/profile', patch, 'PATCH');
    this.app.setState(current => current ? { ...current, profile } : current);
    this._profileDraft.set(profile);
  }

  async exportJournal() {
    this.app.setActionError('');
    try {
      const response = await fetch('/api/export');
      if (!response.ok) throw new Error('Export failed (' + response.status + ').');
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'imprint-' + localDay() + '.json';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { this.app.setActionError(errorText(error)); }
  }
}
