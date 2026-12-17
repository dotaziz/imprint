import {
  ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, reflectComponentType, resource, untracked, ViewContainerRef,
  type ComponentRef, type OutputRefSubscription, type Type,
} from '@angular/core';
import { featureViews, type FeatureSlot } from './feature-registry';

/**
 * Renders a feature component registered in feature-registry.ts, lazily. The component is inserted as this element's
 * next sibling (this host is `display: contents`), so CSS sees it where React rendered it.
 * `key` recreates the component when it changes (React's `key=`).
 */
@Component({
  selector: 'app-feature-slot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents', '[attr.data-slot-name]': 'name()' },
  template: '',
})
export class FeatureSlotComponent {
  readonly name = input.required<FeatureSlot>();
  readonly inputs = input<Record<string, unknown>>({});
  readonly outputs = input<Record<string, (value: never) => void>>({});
  readonly key = input<unknown>(undefined);

  private readonly viewContainer = inject(ViewContainerRef);
  private ref: ComponentRef<unknown> | null = null;
  private subscriptions: OutputRefSubscription[] = [];
  private readonly type = resource({
    params: () => ({ name: this.name() }),
    loader: async ({ params }) => {
      const load = featureViews[params.name];
      if (!load) return null;
      try { return await load(); }
      catch (error) {
        console.error(`Could not load ${params.name}`, error);
        return null;
      }
    },
  });

  constructor() {
    effect(() => {
      const type = this.type.hasValue() ? this.type.value() : null;
      this.key();
      untracked(() => this.create(type));
    });
    effect(() => {
      const inputs = this.inputs();
      const ref = this.ref;
      if (ref) untracked(() => this.apply(ref, inputs));
      this.type.value();
      this.key();
    });
    inject(DestroyRef).onDestroy(() => this.destroy());
  }

  private create(type: Type<unknown> | null) {
    this.destroy();
    if (!type) return;
    this.ref = this.viewContainer.createComponent(type);
    this.apply(this.ref, untracked(this.inputs));
    const instance = this.ref.instance as Record<string, { subscribe?: (callback: (value: never) => void) => OutputRefSubscription }>;
    for (const name of Object.keys(untracked(this.outputs))) {
      const output = instance[name];
      if (output?.subscribe) this.subscriptions.push(output.subscribe(value => untracked(this.outputs)[name]?.(value)));
    }
  }

  private apply(ref: ComponentRef<unknown>, inputs: Record<string, unknown>) {
    const declared = new Set(reflectComponentType(ref.componentType as Type<unknown>)?.inputs.map(item => item.templateName) ?? []);
    for (const [name, value] of Object.entries(inputs)) if (declared.has(name)) ref.setInput(name, value);
  }

  private destroy() {
    for (const subscription of this.subscriptions) subscription.unsubscribe();
    this.subscriptions = [];
    this.ref?.destroy();
    this.ref = null;
  }
}
