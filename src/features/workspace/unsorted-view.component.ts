import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LucidePlus } from '@lucide/angular';
import { UNSORTED_AREA_ID, type LibraryDocument } from '../../../shared/library';
import type { IdeaView } from '../../../shared/learnings';
import { PageHeaderComponent } from '../../components/page-header.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { LearningsComponent } from '../learnings/learnings.component';
import { injectDocumentPicker } from '../library/document-picker';
import { FileDropDirective } from '../library/file-drop.directive';
import { LibraryStore } from '../library/library.store';
import { ResourcesComponent } from '../library/resources.component';
import { OrganizeStore, type PlaceChoice } from '../organize/organize.store';
import { PlacePickerComponent } from '../organize/place-picker.component';
import { areaTitle, ideaPlace } from './places';

/** Unsorted: resources without a place, each waiting to be moved, and their learnings. `view:unsorted` slot. */
@Component({
  selector: 'app-unsorted-view',
  imports: [PageHeaderComponent, UiButtonComponent, LearningsComponent, FileDropDirective, ResourcesComponent, PlacePickerComponent, LucidePlus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<section class="page desk-page" [appFileDrop]="picker">
    <header appPageHeader title="Unsorted">
      <button slot="actions" appUiButton variant="outline" (click)="picker.pick()"><svg lucidePlus [size]="16" />Add</button>
    </header>
    <div class="workspace-overview">
      <app-resources [picker]="picker" (move)="moving.set($event)" />
      <app-learnings [filter]="filter" [documents]="documents()" [placeOf]="placeOf" [areaOf]="areaOf" />
    </div>
    <app-place-picker [open]="!!moving()" (openChange)="$event || moving.set(null)" [currentWorkspaceId]="moving()?.workspaceId" [pick]="pickPlace" />
  </section>`,
})
export class UnsortedViewComponent {
  private readonly library = inject(LibraryStore);
  private readonly organize = inject(OrganizeStore);
  protected readonly picker = injectDocumentPicker(() => undefined);
  protected readonly moving = signal<LibraryDocument | null>(null);
  protected readonly filter = { courseId: UNSORTED_AREA_ID };
  protected readonly documents = computed(() => this.library.data()?.documents ?? []);
  protected readonly placeOf = (idea: IdeaView) => ideaPlace(this.library.data(), idea);
  protected readonly areaOf = (id: string) => areaTitle(this.library.data(), id);
  protected readonly pickPlace = (choice: PlaceChoice) => this.organize.place(this.moving()!.id, choice);
}
