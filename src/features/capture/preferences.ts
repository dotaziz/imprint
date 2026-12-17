import { inject } from '@angular/core';
import { AutoCheckStore } from './auto-check.store';

export { AutoCheckStore } from './auto-check.store';

/** useAutoCheck as `[value, update]` (value is a signal). Call in an injection context. */
export function injectAutoCheck() {
  const store = inject(AutoCheckStore);
  return [store.value, (on: boolean) => store.update(on)] as const;
}
