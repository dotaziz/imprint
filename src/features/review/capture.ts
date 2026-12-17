import { untracked } from '@angular/core';
import type { WaitingAnswer } from '../../../shared/devices';
import type { PracticeStore } from '../practice/practice.store';
import { injectCaptureState } from '../capture/capture';

export { injectCaptureState, injectCheck, spokenWords, type Capture } from '../capture/capture';
export { forgetCapture } from './forget-capture';

/**
 * useCapture: a capture whose typed text is the practice draft `draft`. Getters for the draft key and the phone
 * answer it is waiting for (null once checked). Call in an injection context.
 */
export function injectCapture(practice: PracticeStore, draft: () => string, waiting?: () => Omit<WaitingAnswer, 'key'> | null | undefined) {
  return injectCaptureState(() => 'practice:' + draft(), () => practice.drafts()[draft()] ?? '', value => practice.setDraft(untracked(draft), value), waiting);
}
