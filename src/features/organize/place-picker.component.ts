import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, model, signal, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideCheck, LucidePlus } from '@lucide/angular';
import { courseTint } from '../../../shared/library';
import { errorText } from '../../lib/api';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiCourseDotDirective } from '../../components/ui/badge.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiDialogComponent, UiDialogContentDirective, UiDialogTitleDirective } from '../../components/ui/dialog.component';
import { UiInputDirective } from '../../components/ui/input.directive';
import { LibraryStore } from '../library/library.store';
import type { PlaceChoice } from './organize.store';

type Draft = { areaId?: string; area: string; workspace: string };

/**
 * "Move to": every area with its workspaces, plus a new workspace or area typed in place.
 * `<app-place-picker [(open)]="moving" [currentWorkspaceId]="id" [pick]="choice => organize.place(documentId, choice)" />`
 */
@Component({
  selector: 'app-place-picker',
  imports: [NgTemplateOutlet, UiAlertComponent, UiCourseDotDirective, UiButtonComponent, UiDialogComponent, UiDialogTitleDirective, UiInputDirective, UiDialogContentDirective, LucideCheck, LucidePlus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-ui-dialog [open]="open()" (openChange)="close($event)" panelClass="place-picker">
    <ng-template appUiDialogContent>
      <h2 appUiDialogTitle>Move to</h2>
      <div class="place-areas">
        @for (area of areas(); track area.id) {
          <section class="place-area" [attr.data-tint]="tintOf(area)" [attr.aria-label]="area.title">
            <h3><span appUiCourseDot [tint]="tintOf(area)"></span>{{ area.title }}</h3>
            @for (workspace of workspacesOf(area.id); track workspace.id) {
              <button appUiButton variant="ghost" class="place-option" [disabled]="busy()" [attr.aria-current]="workspace.id === currentWorkspaceId() || null"
                (click)="choose({ areaId: area.id, workspaceId: workspace.id })">
                <span>{{ workspace.title }}</span>@if (workspace.id === currentWorkspaceId()) { <svg lucideCheck [size]="15" aria-hidden="true" /> }
              </button>
            }
            @if (draft()?.areaId === area.id) {
              <ng-container [ngTemplateOutlet]="draftForm" [ngTemplateOutletContext]="{ $implicit: area.id }" />
            } @else {
              <button appUiButton variant="ghost" size="sm" class="place-new" [disabled]="busy()" (click)="draft.set({ areaId: area.id, area: '', workspace: '' })"><svg lucidePlus [size]="14" />New workspace</button>
            }
          </section>
        }
        @if (draft() && !draft()!.areaId) {
          <ng-container [ngTemplateOutlet]="draftForm" [ngTemplateOutletContext]="{ $implicit: undefined }" />
        } @else {
          <button appUiButton variant="ghost" size="sm" class="place-new" [disabled]="busy()" (click)="draft.set({ area: '', workspace: '' })"><svg lucidePlus [size]="14" />New area</button>
        }
      </div>
      @if (error()) { <div appUiAlert variant="destructive">{{ error() }}</div> }
    </ng-template>
  </app-ui-dialog>
  <ng-template #draftForm let-areaId>
    <form class="place-draft" (submit)="submitDraft($event)">
      @if (!areaId) {
        <input #first appUiInput aria-label="Area" placeholder="Area" maxlength="160" [value]="draft()?.area ?? ''" (input)="setDraft('area', $any($event.target).value)" />
      }
      <input #first appUiInput aria-label="Workspace" placeholder="Workspace" maxlength="160" [value]="draft()?.workspace ?? ''" (input)="setDraft('workspace', $any($event.target).value)" />
      <button appUiButton type="submit" variant="outline" size="sm" [loading]="busy()" [disabled]="!draft()?.workspace?.trim() || (!areaId && !draft()?.area?.trim())">Add</button>
    </form>
  </ng-template>`,
})
export class PlacePickerComponent {
  readonly open = model(false);
  readonly currentWorkspaceId = input<string>();
  readonly pick = input.required<(choice: PlaceChoice) => Promise<unknown>>();

  private readonly library = inject(LibraryStore);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly draft = signal<Draft | null>(null);
  protected readonly areas = computed(() => this.library.data()?.courses ?? []);
  private readonly workspaces = computed(() => this.library.data()?.workspaces ?? []);
  // The draft's first field (area, or workspace in an existing area): React's autoFocus.
  private readonly first = viewChild<ElementRef<HTMLInputElement>>('first');
  protected readonly tintOf = courseTint;

  constructor() {
    effect(() => this.first()?.nativeElement.focus());
  }

  protected workspacesOf(areaId: string) { return this.workspaces().filter(workspace => workspace.areaId === areaId); }

  protected close(next: boolean) {
    // The dialog closes itself on Escape or the backdrop; while a move is saving, keep the draft so the result still lands.
    this.open.set(next);
    if (this.busy()) return;
    if (!next) { this.draft.set(null); this.error.set(''); }
  }

  protected setDraft(field: 'area' | 'workspace', value: string) {
    this.draft.update(current => current && { ...current, [field]: value });
  }

  protected async choose(choice: PlaceChoice) {
    if (this.busy()) return;
    this.busy.set(true); this.error.set('');
    try { await this.pick()(choice); this.open.set(false); this.draft.set(null); }
    catch (failure) { this.error.set(errorText(failure)); }
    finally { this.busy.set(false); }
  }

  protected submitDraft(event: Event) {
    event.preventDefault();
    const draft = this.draft();
    if (!draft || !draft.workspace.trim() || (!draft.areaId && !draft.area.trim())) return;
    const areaId = draft.areaId ?? crypto.randomUUID();
    void this.choose({ areaId, workspaceId: crypto.randomUUID(), newWorkspaceTitle: draft.workspace.trim(),
      ...(draft.areaId ? {} : { newAreaTitle: draft.area.trim() }) });
  }
}
