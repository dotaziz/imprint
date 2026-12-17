import { InjectionToken } from '@angular/core';
import { readPhoto, type ChatPhotos } from '../photos/chat-photos';

/** "Ask about this graph": puts the plot source in the composer and attaches a snapshot. Provided by the conversation (PlotAskContext). */
export type PlotAsk = (source: string, snapshot: Blob) => void;
export const PLOT_ASK = new InjectionToken<PlotAsk | null>('PlotAsk', { providedIn: 'root', factory: () => null });

/** usePlotAsk as a plain function. */
export function plotAsk({ setDraft, photos, focus }: {
  setDraft: (update: (current: string) => string) => void; photos: ChatPhotos; focus?: () => HTMLTextAreaElement | null | undefined;
}): PlotAsk {
  return (source, snapshot) => {
    const block = '```plot\n' + source + '\n```';
    setDraft(current => current.trim() ? current.trimEnd() + '\n\n' + block : block);
    focus?.()?.focus();
    void readPhoto(new File([snapshot], 'plot.png', { type: 'image/png' }))
      .then(image => photos.add([image]))
      .catch(failure => photos.setError(failure instanceof Error ? failure.message : 'Could not attach this graph.'));
  };
}
