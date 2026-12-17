import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';
import { LucideX } from '@lucide/angular';
import { everyDay, type UsualTime, type Weekday } from '../../../shared/preferences';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiInputDirective } from '../../components/ui/input.directive';
import { UiToolbarButtonComponent, UiToolbarDirective } from '../../components/ui/toolbar.component';

const weekdays: { day: Weekday; label: string; name: string }[] = [
  { day: 1, label: 'M', name: 'Monday' }, { day: 2, label: 'T', name: 'Tuesday' }, { day: 3, label: 'W', name: 'Wednesday' }, { day: 4, label: 'T', name: 'Thursday' },
  { day: 5, label: 'F', name: 'Friday' }, { day: 6, label: 'S', name: 'Saturday' }, { day: 0, label: 'S', name: 'Sunday' },
];
export const firstTime: UsualTime = { time: '18:00', days: everyDay };

/** "18:00" or "9:00, 18:00", for a "Default (…)" label. */
export const timesText = (times: UsualTime[]) => times.length ? times.map(usual => usual.time.replace(/^0(\d)/, '$1')).join(', ') : 'None';

/**
 * Each usual time as a row: the time, its days, and remove; then Add.
 * `<app-usual-times [value]="times" (valueChange)="save($event)" labelledBy="heading-id" />` (React `times` + `onChange`).
 * The host is `display: contents` with class `settings-usual-times`; settings.css gives its rows the card's row spacing and hairlines.
 */
@Component({
  selector: 'app-usual-times',
  imports: [UiButtonComponent, UiInputDirective, UiToolbarDirective, UiToolbarButtonComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-usual-times', style: 'display: contents' },
  template: `@for (usual of value(); track $index; let index = $index) {
      <div class="settings-hours" role="group" [attr.aria-labelledby]="labelledBy()">
        <input appUiInput type="time" aria-label="Time" [value]="usual.time" required (input)="setTime(index, $event)" />
        <div appUiToolbar aria-label="Days">
          @for (weekday of weekdays; track weekday.day) {
            <button appUiToolbarButton [variant]="usual.days.includes(weekday.day) ? 'secondary' : 'ghost'" size="icon" [attr.aria-label]="weekday.name"
              [attr.aria-pressed]="usual.days.includes(weekday.day)" (click)="toggleDay(index, weekday.day)">{{ weekday.label }}</button>
          }
        </div>
        <button appUiButton variant="icon" size="icon" aria-label="Remove" (click)="remove(index)"><svg lucideX [size]="16" /></button>
      </div>
    }
    <div><button appUiButton variant="outline" size="sm" (click)="add()">Add</button></div>`,
})
export class UsualTimesComponent {
  readonly value = model.required<UsualTime[]>();
  readonly labelledBy = input.required<string>();
  protected readonly weekdays = weekdays;

  private edit(index: number, next: UsualTime) {
    this.value.set(this.value().map((time, i) => i === index ? next : time));
  }

  protected setTime(index: number, event: Event) {
    const time = (event.target as HTMLInputElement).value;
    if (time) this.edit(index, { ...this.value()[index], time });
  }

  protected toggleDay(index: number, day: Weekday) {
    const times = this.value();
    const days = times[index].days.includes(day) ? times[index].days.filter(d => d !== day) : [...times[index].days, day];
    if (days.length) this.edit(index, { ...times[index], days });
  }

  protected remove(index: number) {
    this.value.set(this.value().filter((_, i) => i !== index));
  }

  protected add() {
    const times = this.value();
    this.value.set([...times, times.at(-1) ?? firstTime]);
  }
}
