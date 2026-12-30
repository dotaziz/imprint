import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import type { ModelProvider, ModelSelection, ModelSettingsView, ReasoningEffort } from '../../../../shared/model-settings';
import { modelFamily, newestOfFamily } from '../../../../shared/model-settings';
import type { Profile } from '../../../../shared/types';
import { UiAlertComponent } from '../../../components/ui/alert.component';
import { UiBadgeComponent } from '../../../components/ui/badge.component';
import { UiButtonComponent } from '../../../components/ui/button.component';
import { UiCheckboxComponent } from '../../../components/ui/checkbox.component';
import { UiSelectComponent, type SelectOption } from '../../../components/ui/select.component';
import { LearningStore } from '../../../learning.store';
import { errorText, requestJson } from '../../../lib/api';
import { injectPreferences } from '../preferences.store';
import { SettingsGroupComponent } from '../settings-group.component';
import { SettingsPageService } from '../settings-page.service';
import { SettingsStore } from '../settings.store';

const recommendedFamilies = new Set(['gpt-astra', 'claude-opus']);

const effortLabels: Record<ReasoningEffort, string> = {
  none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Maximum', ultra: 'Ultra',
};

const languages: SelectOption[] = [{ value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }];

/** Connection, model and effort wait for Save, so the model or billing provider never changes by accident; the rest saves on change. */
@Component({
  selector: 'app-imprint-section',
  imports: [UiAlertComponent, UiBadgeComponent, UiButtonComponent, UiCheckboxComponent, UiSelectComponent, SettingsGroupComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-groups' },
  templateUrl: './imprint-section.component.html',
})
export class ImprintSectionComponent {
  protected readonly settings = inject(SettingsStore);
  private readonly learning = inject(LearningStore);
  private readonly page = inject(SettingsPageService);
  protected readonly preferences = injectPreferences();
  protected readonly languages = languages;
  protected readonly data = signal<ModelSettingsView | null>(null);
  protected readonly draft = signal<Required<ModelSelection> | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly profileError = signal('');
  private readonly reloads = signal(0);

  protected readonly providerModels = computed(() => this.data()?.models.filter(model => model.provider === this.draft()?.provider) ?? []);
  protected readonly providerError = computed(() => this.data()?.providers.find(provider => provider.id === this.draft()?.provider)?.error);
  protected readonly selectedModel = computed(() => this.providerModels().find(model => model.id === this.draft()?.model));
  protected readonly modelValid = computed(() => { const draft = this.draft(); return !!draft && !!this.selectedModel()?.efforts.includes(draft.reasoningEffort); });
  protected readonly providerChanged = computed(() => { const data = this.data(), draft = this.draft(); return !!data && !!draft && draft.provider !== data.selection.provider; });
  protected readonly changed = computed(() => {
    const data = this.data(), draft = this.draft();
    return !!data && !!draft && (this.providerChanged() || draft.model !== data.selection.model || draft.reasoningEffort !== data.selection.reasoningEffort);
  });
  protected readonly providerName = computed(() => this.data()?.providers.find(provider => provider.id === this.draft()?.provider)?.name);
  protected readonly providerOptions = computed<SelectOption[]>(() => this.data()?.providers.map(provider => ({ value: provider.id, label: provider.name })) ?? []);
  protected readonly modelOptions = computed<SelectOption[]>(() => {
    const draft = this.draft();
    if (!draft) return [];
    return [
      ...(!this.selectedModel() && draft.model ? [{ value: draft.model, label: `${draft.model} (unavailable)`, disabled: true }] : []),
      ...this.providerModels().map(model => ({ value: model.id, label: model.name, badge: recommendedFamilies.has(modelFamily(model.id)) && newestOfFamily(model.id, this.providerModels())?.id === model.id ? 'Recommended' : undefined })),
    ];
  });
  protected readonly effortOptions = computed<SelectOption[]>(() => {
    const draft = this.draft(), selected = this.selectedModel();
    if (!draft) return [];
    return [
      ...(!selected?.efforts.includes(draft.reasoningEffort) ? [{ value: draft.reasoningEffort, label: `${effortLabels[draft.reasoningEffort]} (unavailable)`, disabled: true }] : []),
      ...(selected?.efforts ?? []).map(effort => ({
        value: effort, label: effortLabels[effort],
        badge: modelFamily(draft.model) === 'gpt-astra' && (effort === 'medium' || effort === 'high') ? 'Recommended' : undefined,
      })),
    ];
  });

  constructor() {
    effect(onCleanup => {
      this.reloads();
      const controller = new AbortController();
      this.error.set('');
      requestJson<ModelSettingsView>('/api/model-settings', { signal: controller.signal }, { timeoutMs: 30000 })
        .then(next => { this.data.set(next); this.draft.set(next.selection); })
        .catch(failure => { if (!controller.signal.aborted) this.error.set(errorText(failure)); });
      onCleanup(() => controller.abort());
    });
  }

  protected reload() {
    this.reloads.update(value => value + 1);
  }

  protected chooseProvider(value: string) {
    const data = this.data(), draft = this.draft();
    if (!data || !draft) return;
    const provider = value as ModelProvider;
    const first = data.models.find(model => model.provider === provider);
    this.draft.set({ provider, model: first?.id ?? '', reasoningEffort: first?.defaultEffort ?? draft.reasoningEffort });
  }

  protected chooseModel(model: string) {
    const draft = this.draft();
    const option = this.providerModels().find(item => item.id === model);
    if (!draft || !option) return;
    this.draft.set({ provider: draft.provider, model, reasoningEffort: option.efforts.includes(draft.reasoningEffort) ? draft.reasoningEffort : option.defaultEffort });
  }

  protected chooseEffort(reasoningEffort: string) {
    const draft = this.draft();
    if (draft) this.draft.set({ ...draft, reasoningEffort: reasoningEffort as ReasoningEffort });
  }

  protected cancel() {
    const data = this.data();
    if (data) this.draft.set(data.selection);
    this.error.set('');
  }

  protected async save() {
    if (this.busy() || !this.changed() || !this.modelValid()) return;
    this.busy.set(true); this.error.set('');
    try {
      await this.page.track((async () => {
        const next = await requestJson<ModelSettingsView>('/api/model-settings', { method: 'PATCH', body: JSON.stringify(this.draft()) });
        this.data.set(next); this.draft.set(next.selection);
        await this.learning.refresh();
      })());
    } catch (failure) { this.error.set(errorText(failure)); }
    finally { this.busy.set(false); }
  }

  protected async changeLanguage(language: string) {
    this.profileError.set('');
    try { await this.page.track(this.settings.updateProfile({ language: language as Profile['language'] })); }
    catch (failure) { this.profileError.set(errorText(failure)); }
  }

  protected setWebSearch(on: boolean) {
    void this.page.track(this.preferences.update({ webSearch: on }));
  }
}
