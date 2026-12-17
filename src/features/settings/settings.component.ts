import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import { LucideCheck, LucideChevronLeft, LucideChevronRight } from '@lucide/angular';
import { AppLinkComponent } from '../../components/app-link.component';
import { PageHeaderComponent } from '../../components/page-header.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { RouteState } from '../../app/route-state.service';
import { findSection, settingsSections } from './sections';
import { SettingsPageService, type SaveState } from './settings-page.service';
import { SettingsStore } from './settings.store';

const narrowQuery = '(max-width: 760px)';
const sectionPath = (id: string) => '/settings?section=' + id;

/** The save status line beside a section's title. */
@Component({
  selector: 'p[appSettingsSaved]',
  imports: [LucideCheck],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-saved', role: 'status', '[attr.data-state]': 'state()' },
  template: `@switch (state()) {
    @case ('saving') { Saving… }
    @case ('saved') { <svg lucideCheck [size]="14" aria-hidden="true" />Saved }
  }`,
})
export class SettingsSavedComponent {
  readonly state = input.required<SaveState>();
}

/**
 * Settings (slot `view:settings`): one section at a time from ?section=. On a narrow screen, no section means the list of sections.
 * Inputs are what App passed; the rest comes from SettingsStore / LearningStore.
 */
@Component({
  selector: 'app-settings',
  imports: [NgComponentOutlet, AppLinkComponent, PageHeaderComponent, UiCardDirective, SettingsSavedComponent, LucideChevronLeft, LucideChevronRight],
  providers: [SettingsPageService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  templateUrl: './settings.component.html',
})
export class SettingsComponent {
  readonly memoryRevision = input('');
  readonly discuss = input<(text: string) => void>(() => undefined);
  readonly actionError = input('');

  protected readonly settings = inject(SettingsStore);
  protected readonly page = inject(SettingsPageService);
  private readonly routeState = inject(RouteState);
  protected readonly sections = settingsSections;
  protected readonly sectionPath = sectionPath;
  protected readonly narrow = signal(window.matchMedia(narrowQuery).matches);
  protected readonly section = computed(() => findSection(new URLSearchParams(this.routeState.location().search).get('section')) ?? (this.narrow() ? undefined : settingsSections[0]));

  constructor() {
    const query = window.matchMedia(narrowQuery);
    const changed = () => this.narrow.set(query.matches);
    query.addEventListener('change', changed);
    inject(DestroyRef).onDestroy(() => { query.removeEventListener('change', changed); this.page.dispose(); });

    effect(() => {
      this.page.memoryRevision.set(this.memoryRevision());
      this.page.actionError.set(this.actionError());
      this.page.discuss.set(this.discuss());
    });
    const sectionId = computed(() => this.section()?.id);
    effect(() => { sectionId(); untracked(() => this.page.resetSave()); });
  }
}
