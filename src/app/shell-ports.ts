import { InjectionToken, signal, type Signal } from '@angular/core';
import type { LibraryMark, LibraryView } from '../../shared/library';
import type { Command } from '../components/ui/command-palette.component';
import { injectChatPhotos, type ChatPhotos } from '../components/photos/chat-photos';

/*
 * The frame (src/app, src/learning) needs a few things that feature stores own. It reads them through these
 * tokens so it compiles and runs before the features are ported. Each token has a working "nothing yet" default.
 * A feature binds its store or service in src/app/feature-registry.ts (`featureProviders`), usually with
 * `{ provide: SHELL_LIBRARY, useExisting: LibraryStore }` – the store only has to be structurally compatible,
 * which the Store API rule (same member names as the React hook) already gives.
 */

/** From useLibrary (features/library): what the rail, tabs, palette and views need. */
export interface ShellLibrary {
  data: Signal<LibraryView | null>;
  /** Documents opened so far, with their marks: the recall card names the document and pages a mark covers. */
  details: Signal<Record<string, { title: string; marks: { id: string; section: { fromPage: number; toPage: number }; recall: LibraryMark['recall']; error?: string }[] }>>;
  uploads: Signal<Record<string, { id: string; workspaceId?: string }>>;
  refresh(): Promise<void>;
  createCourse(title: string): Promise<{ id: string }>;
  createWorkspace(areaId: string, title: string): Promise<{ id: string }>;
}
export const SHELL_LIBRARY = new InjectionToken<ShellLibrary>('ShellLibrary', {
  providedIn: 'root',
  factory: () => ({
    data: signal(null), details: signal({}), uploads: signal({}), refresh: async () => undefined,
    createCourse: () => Promise.reject(new Error('Areas are not available yet.')),
    createWorkspace: () => Promise.reject(new Error('Workspaces are not available yet.')),
  }),
});

/** From usePractice (features/practice): the due count on Review. */
export interface ShellPractice { due: Signal<number> }
export const SHELL_PRACTICE = new InjectionToken<ShellPractice>('ShellPractice', { providedIn: 'root', factory: () => ({ due: signal(0) }) });

/** From useMapUnlocked (features/map). The frame calls `check(trigger)` whenever the due count or resource count changes. */
export interface ShellMap { unlocked: Signal<boolean>; check(trigger: string): void }
export const SHELL_MAP = new InjectionToken<ShellMap>('ShellMap', { providedIn: 'root', factory: () => ({ unlocked: signal(false), check: () => undefined }) });

/**
 * Something is waiting on Home (features/organize + connections + capture + agent): React's
 * `!!learning.unreadCount || waitingItems(library, prompts, sketches, offers, timeAsks).length > 0` without the unread part,
 * which the frame adds itself.
 */
export interface ShellWaiting { count: Signal<number> }
export const SHELL_WAITING = new InjectionToken<ShellWaiting>('ShellWaiting', { providedIn: 'root', factory: () => ({ count: signal(0) }) });

/** From features/plugins: view titles for tabs and the palette's plugin commands; `ownsLanguage` routes fenced blocks to PluginBlock. */
export interface ShellPlugins {
  viewTitle(pluginId: string, viewId: string): string | undefined;
  commands: Signal<readonly Command[]>;
  ownsLanguage(language: string): boolean;
}
export const SHELL_PLUGINS = new InjectionToken<ShellPlugins>('ShellPlugins', {
  providedIn: 'root', factory: () => ({ viewTitle: () => undefined, commands: signal([]), ownsLanguage: () => false }),
});

/** What the palette tells search: whether it is open, the scoped workspace, and how to hand a question to the conversation. */
export interface PaletteSearchContext { open: Signal<boolean>; workspaceId: Signal<string | undefined>; ask: (question: string) => void }
/** From usePaletteSearch (features/search). Opening past work (PastWorkDialog) belongs to search's own `overlay:pastWork` slot. */
export interface ShellSearch {
  lead: Signal<readonly Command[]>;
  tail: Signal<readonly Command[]>;
  setQuery(query: string): void;
  configure(context: PaletteSearchContext): void;
}
export const SHELL_SEARCH = new InjectionToken<ShellSearch>('ShellSearch', {
  providedIn: 'root', factory: () => ({ lead: signal([]), tail: signal([]), setQuery: () => undefined, configure: () => undefined }),
});

/** From useDocumentPicker (features/library): "Add a file" in the palette and the conversation's attach menu. */
export interface ShellUpload { pick(workspaceId: string | undefined): void; error: Signal<string>; setError(message: string): void }
export const SHELL_UPLOAD = new InjectionToken<ShellUpload>('ShellUpload', {
  providedIn: 'root', factory: () => ({ pick: () => undefined, error: signal(''), setError: () => undefined }),
});

/**
 * Organise proposals and connection prompts linked from conversation messages (React's renderOrganize / renderPrompts).
 * 'cards': render the `conversation:organize` / `conversation:prompts` slot with `{ ids }`; 'hidden': pinned elsewhere, leave the
 * message out; 'text': not loaded, show the message as text.
 */
export type CardState = 'cards' | 'hidden' | 'text';
export interface ShellConversationCards { organize(ids: string[]): CardState; prompts(ids: string[]): CardState }
export const SHELL_CONVERSATION_CARDS = new InjectionToken<ShellConversationCards>('ShellConversationCards', {
  providedIn: 'root', factory: () => ({ organize: () => 'text', prompts: () => 'text' }),
});

/**
 * The composer's capture (useComposerCapture in features/capture): photos, the live page, voice and notes.
 * The default is photos only. Draft and tools UI come from the `capture:draft` / `capture:tools` slots with `{ capture }`.
 */
export interface ComposerTaken { images: string[]; recordingIds: string[]; heard?: string }
export interface ComposerCaptureLike {
  photos: ChatPhotos;
  /** Something besides text is ready to send. */
  hasWork: Signal<boolean>;
  /** Recording or processing; sending waits. */
  settling: Signal<boolean>;
  voiceError: Signal<string>;
  setVoiceError(message: string): void;
  setFocused(focused: boolean): void;
  /** Collects what is attached for sending; null when nothing could be taken. */
  take(): Promise<ComposerTaken | null>;
  clear(): void;
  /** True when the feature renders its own draft/tools (the capture slots); false uses the photo draft and actions. */
  custom: boolean;
}
export type ComposerCaptureFactory = (key: () => string, context: () => { workspaceId?: string }, options: () => { shortcuts: boolean }) => ComposerCaptureLike;

/** Photos only, for when features/capture is not bound. Must be called in an injection context. */
export const photosOnlyCapture: ComposerCaptureFactory = key => {
  const photos = injectChatPhotos(key);
  return {
    photos, custom: false,
    hasWork: photos.hasImages, settling: signal(false), voiceError: signal(''), setVoiceError: () => undefined, setFocused: () => undefined,
    take: async () => ({ images: photos.images(), recordingIds: [] }),
    clear: () => photos.clear(),
  };
};
export const COMPOSER_CAPTURE = new InjectionToken<ComposerCaptureFactory>('ComposerCapture', { providedIn: 'root', factory: () => photosOnlyCapture });
