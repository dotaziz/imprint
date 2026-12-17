import { Injectable, signal } from '@angular/core';
import { appStorage } from '../../storage';

const AUTO_CHECK_KEY = 'imprint:liveAutoCheck';

/** useAutoCheck, per device: take the picture by itself once the page has been still for a few seconds after writing. */
@Injectable({ providedIn: 'root' })
export class AutoCheckStore {
  private readonly _value = signal(appStorage.getItem(AUTO_CHECK_KEY) === 'on');
  readonly value = this._value.asReadonly();

  update(on: boolean) {
    appStorage.setItem(AUTO_CHECK_KEY, on ? 'on' : 'off');
    this._value.set(on);
  }
}
