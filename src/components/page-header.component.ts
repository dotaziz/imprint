import { afterRenderEffect, ChangeDetectionStrategy, Component, ElementRef, input, signal, viewChild } from '@angular/core';

const filled = (element: HTMLElement) => [...element.childNodes].some(node => node.nodeType === Node.ELEMENT_NODE || !!node.textContent?.trim());

/**
 * `<header appPageHeader title="Review"> <nav slot="lead" …/> <div slot="actions">…</div> <p slot="sub">…</p> </header>`.
 * Empty slots are hidden, standing in for React's conditional wrappers.
 */
@Component({
  selector: 'header[appPageHeader]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'page-header ui-page-header', 'data-slot': 'page-header' },
  template: `<div #lead class="ui-page-header-lead" [style.display]="has().lead ? null : 'none'"><ng-content select="[slot=lead]" /></div>
    <div class="ui-page-header-row">
      <div class="page-header-copy"><h1>{{ title() }}<ng-content select="[slot=title]" /></h1></div>
      <div #actions class="page-header-actions" [style.display]="has().actions ? null : 'none'"><ng-content select="[slot=actions]" /></div>
    </div>
    <div #sub class="ui-page-header-sub" [style.display]="has().sub ? null : 'none'"><ng-content select="[slot=sub]" /></div>`,
})
export class PageHeaderComponent {
  readonly title = input('');
  private readonly lead = viewChild.required<ElementRef<HTMLElement>>('lead');
  private readonly actions = viewChild.required<ElementRef<HTMLElement>>('actions');
  private readonly sub = viewChild.required<ElementRef<HTMLElement>>('sub');
  protected readonly has = signal({ lead: false, actions: false, sub: false });

  constructor() {
    afterRenderEffect(() => {
      const next = { lead: filled(this.lead().nativeElement), actions: filled(this.actions().nativeElement), sub: filled(this.sub().nativeElement) };
      const current = this.has();
      if (next.lead !== current.lead || next.actions !== current.actions || next.sub !== current.sub) this.has.set(next);
    });
  }
}
