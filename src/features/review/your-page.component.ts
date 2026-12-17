import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ErrorMark } from '../../../shared/answers';
import type { PublicItem } from '../../../shared/practice';
import { photoSource, type PhotoOpen } from '../../components/study/photos';
import type { AttemptRecord } from '../practice/practice.store';
import { BlockReplayComponent } from '../blocks/question-block.component';
import { MarkedPhotoComponent } from '../capture/marked-photo.component';
import { SpokenAnswersComponent } from '../capture/spoken-answers.component';
import { pinsOn, type Players } from '../capture/marks';

/** The work as handed in, read-only, with numbered pins where Imprint found something to fix. inline: inside a summary row, without its card surface. */
@Component({
  selector: 'section[appYourPage]',
  imports: [BlockReplayComponent, MarkedPhotoComponent, SpokenAnswersComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class]': 'inline() ? "sitting-handed is-inline" : "ui-card sitting-handed"', '[attr.data-slot]': 'inline() ? null : "card"', 'aria-label': 'Your page' },
  template: `@let body = record().body;
    @for (photo of photos(); track $index) {
      <app-marked-photo [src]="photo.src" [pins]="photo.pins" [label]="'Open photo ' + ($index + 1) + ' of your page'" [open]="photo.open" />
    }
    @if (recordingIds().length) { <app-spoken-answers [recordings]="recordingIds()" [players]="players()" /> }
    @if (body.heard) { <p class="sitting-handed-text">{{ body.heard }}</p> }
    @if (body.answerText) { <p class="sitting-handed-text">{{ body.answerText }}</p> }
    @if (body.confidence === 'dont_know') { <p class="sitting-handed-empty">Didn't know</p> }
    <app-block-replay [item]="item()" [view]="record().view" [result]="body.block" />`,
})
export class YourPageComponent {
  readonly item = input.required<PublicItem>();
  readonly record = input.required<AttemptRecord>();
  readonly errors = input.required<ErrorMark[]>();
  readonly players = input.required<Players>();
  readonly openPhoto = input.required<(open: PhotoOpen) => void>();
  readonly inline = input(false);

  protected readonly photos = computed(() => {
    const { body, view } = this.record();
    const ids = view?.snapshotIds?.length ? view.snapshotIds : body.images ?? [];
    const errors = this.errors();
    const openPhoto = this.openPhoto();
    return ids.map((id, index) => ({ src: photoSource(id), pins: pinsOn(errors, index), open: (opener: HTMLButtonElement) => openPhoto({ id, opener }) }));
  });
  protected readonly recordingIds = computed(() => this.record().view?.recordingIds ?? this.record().body.recordingIds ?? []);
}
