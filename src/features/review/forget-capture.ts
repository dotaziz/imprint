import { appStorage } from '../../storage';

/** Drops a practice draft's photos and recordings once its run ends. Kept apart from capture.ts so the root practice store does not pull in the capture code. */
export function forgetCapture(draft: string) {
  appStorage.removeItem('imprint:chatPhotos:practice:' + draft);
  appStorage.removeItem('imprint:recordings:practice:' + draft);
}
