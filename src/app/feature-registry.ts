import type { Provider, Type } from '@angular/core';
import { inject } from '@angular/core';
import { COMPOSER_CAPTURE } from './shell-ports';
import { composerCapture } from '../features/capture/composer-capture';
import { SketchesStore } from '../features/capture/sketches.store';
import { ConnectionPromptsStore } from '../features/connections/connection-prompts.store';
import { SHELL_PLUGINS } from './shell-ports';
import { PluginsStore } from '../features/plugins/plugins.store';
import { restoreTheme } from '../features/settings/appearance';
import { SHELL_CONVERSATION_CARDS, SHELL_MAP, SHELL_WAITING } from './shell-ports';
import { MapUnlockedStore } from '../features/map/map-unlocked.store';
import { WaitingStore } from '../features/organize/waiting.store';
import { SHELL_PRACTICE } from './shell-ports';
import { PracticeStore } from '../features/practice/practice.store';
import { SHELL_SEARCH } from './shell-ports';
import { PaletteSearchStore } from '../features/search/palette-search.store';
import { NavigationService } from './navigation.service';
import { injectAgentPresence } from '../features/agent/presence';
import { injectCheckInNotifications } from '../features/agent/check-in-notifications';
import { OffersStore } from '../features/agent/offers.store';
import { SHELL_LIBRARY, SHELL_UPLOAD } from './shell-ports';
import { LibraryStore } from '../features/library/library.store';
import { UploadStore } from '../features/library/document-picker';
import { LearningStore } from '../learning.store';
import { injectWaitingNotifications, waitingKeys } from '../features/notifications/waiting-notifications';

/*
 * THE ONE FILE FEATURE AGENTS EDIT IN src/app. Add your lines; do not touch other agents' lines.
 *
 * 1. featureViews: lazy components the frame renders through <app-feature-slot name="…">. Each loader is a dynamic
 *    import, so a view is code-split like React's lazy views. Inputs are set with setInput (signal inputs are fine);
 *    callbacks are passed as inputs; outputs listed under "outputs" are subscribed. A missing entry renders nothing
 *    (views show a short "not available yet" note), so the app runs while features are being ported.
 * 2. featureProviders: bind your store to a shell port from shell-ports.ts, e.g.
 *      { provide: SHELL_LIBRARY, useExisting: LibraryStore },
 * 3. featureEffects: functions run once in the root App component's injection context, for app-wide hooks React called
 *    in App.tsx (useAgentPresence, useCheckInNotifications, useWaitingNotifications, restoreTheme…), e.g.
 *      () => { inject(WaitingNotifications); },
 *
 * Slot names and what the frame passes (inputs unless noted):
 *   view:home-bar        conversationId?: string, open: (id?: string) => void, onError: (message: string) => void   (HomeBar)
 *   view:library         –  reads RouteState; renders <app-conversation-thread> for its threads; reveal → revealInPlaces()   (LibraryView)
 *   view:review          practice?: undefined, courseId?: string, tag?: string, pretest?: string, startNow: boolean,
 *                        mark?: { courseId: string; markId: string }                                                (ReviewView)
 *   view:workspace       workspace: LibraryWorkspace row, area: LibraryCourse row; render <app-conversation-thread [workspaceId]>   (WorkspaceView)
 *   view:area            area: LibraryCourse row                                                                     (AreaView)
 *   view:unsorted        –                                                                                           (UnsortedView)
 *   view:map             –                                                                                           (MapView)
 *   view:plugin          pluginId: string, viewId: string                                                          (PluginView)
 *   view:settings        memoryRevision: string, discuss: (text: string) => void, actionError: string             (Settings)
 *   home:waiting         –  (Waiting: organise, prompts, sketches, offers, time asks; refreshes offers itself)
 *   home:pick-up         recents: LibraryWorkspace rows                                                              (PickUp)
 *   home:first-steps     –  (FirstSteps, while the library is empty)
 *   workspace:top        workspaceId: string  (TimeAskCard in <section class="waiting" aria-label="Waiting"> + Pretests)
 *   conversation:organize  ids: string[]  (OrganizeCard / OrganizeReceipt for the proposals not pinned)
 *   conversation:prompts   ids: string[]  (PromptCard / PromptReceipt)
 *   capture:draft        capture: ComposerCaptureLike, disabled: boolean   (ComposerDraft)
 *   capture:tools        capture: ComposerCaptureLike, disabled: boolean, attachmentItems?: TemplateRef   (ComposerTools)
 *   capture:spoken-with  recordingIds?: string[], spoken?: string   (SpokenWith)
 *   markdown:plugin      type: string, source: string   (PluginBlock; only used when SHELL_PLUGINS.ownsLanguage(type))
 *   overlay:past-work    –  (PastWorkDialog, opened by search itself)
 *   overlay:plugins      navigate: (href: string) => void   (PluginHost)
 *   dialog:name          open: boolean, heading: string, label: string, submit: (title: string) => Promise<void>;
 *                        outputs: openChange (boolean)   (NameDialog)
 */
export type FeatureSlot =
  | 'view:home-bar' | 'view:library' | 'view:review' | 'view:workspace' | 'view:area' | 'view:unsorted' | 'view:map' | 'view:plugin' | 'view:settings'
  | 'home:waiting' | 'home:pick-up' | 'home:first-steps' | 'workspace:top'
  | 'conversation:organize' | 'conversation:prompts'
  | 'capture:draft' | 'capture:tools' | 'capture:spoken-with'
  | 'markdown:plugin'
  | 'overlay:past-work' | 'overlay:plugins' | 'dialog:name';

export const featureViews: Partial<Record<FeatureSlot, () => Promise<Type<unknown>>>> = {
  'view:library': () => import('../features/library/library-view.component').then(m => m.LibraryViewComponent),
  'dialog:name': () => import('../features/library/name-dialog.component').then(m => m.NameDialogComponent),
  'view:settings': () => import('../features/settings/settings.component').then(m => m.SettingsComponent),
  'view:plugin': () => import('../features/plugins/plugin-view.component').then(m => m.PluginViewComponent),
  'overlay:plugins': () => import('../features/plugins/plugin-host.component').then(m => m.PluginHostComponent),
  'markdown:plugin': () => import('../features/plugins/plugin-block.component').then(m => m.PluginBlockComponent),
  'capture:draft': () => import('../features/capture/composer-draft.component').then(m => m.ComposerDraftComponent),
  'capture:tools': () => import('../features/capture/composer-tools.component').then(m => m.ComposerToolsComponent),
  'capture:spoken-with': () => import('../features/capture/spoken-with.component').then(m => m.SpokenWithComponent),
  'conversation:prompts': () => import('../features/connections/conversation-prompts.component').then(m => m.ConversationPromptsComponent),
  'view:map': () => import('../features/map/map-view.component').then(m => m.MapViewComponent),
  'home:waiting': () => import('../features/organize/waiting.component').then(m => m.WaitingComponent),
  'conversation:organize': () => import('../features/organize/organize-card.component').then(m => m.ConversationOrganizeComponent),
  'view:review': () => import('../features/review/review-view.component').then(m => m.ReviewViewComponent),
  'view:home-bar': () => import('../features/home/home-bar.component').then(m => m.HomeBarComponent),
  'home:pick-up': () => import('../features/home/pick-up.component').then(m => m.PickUpComponent),
  'home:first-steps': () => import('../features/home/first-steps.component').then(m => m.FirstStepsComponent),
  'view:workspace': () => import('../features/workspace/workspace-view.component').then(m => m.WorkspaceViewComponent),
  'view:area': () => import('../features/workspace/area-view.component').then(m => m.AreaViewComponent),
  'view:unsorted': () => import('../features/workspace/unsorted-view.component').then(m => m.UnsortedViewComponent),
  'workspace:top': () => import('../features/agent/workspace-top.component').then(m => m.WorkspaceTopComponent),
  'overlay:past-work': () => import('../features/search/past-work-dialog.component').then(m => m.PastWorkDialogComponent),
};

export const featureProviders: Provider[] = [
  { provide: SHELL_LIBRARY, useExisting: LibraryStore },
  { provide: SHELL_UPLOAD, useExisting: UploadStore },
  { provide: SHELL_PLUGINS, useExisting: PluginsStore },
  { provide: COMPOSER_CAPTURE, useValue: composerCapture },
  { provide: SHELL_MAP, useExisting: MapUnlockedStore },
  { provide: SHELL_WAITING, useExisting: WaitingStore },
  { provide: SHELL_CONVERSATION_CARDS, useExisting: WaitingStore },
  { provide: SHELL_PRACTICE, useExisting: PracticeStore },
  { provide: SHELL_SEARCH, useExisting: PaletteSearchStore },
];

export const featureEffects: Array<() => void> = [
  // App.tsx: useWaitingNotifications(library && learning ? waitingKeys(waitingItems(...), unreadCount) : null).
  () => {
    const library = inject(LibraryStore), learning = inject(LearningStore), waiting = inject(WaitingStore);
    injectWaitingNotifications(() => {
      const data = learning.data();
      return library.data() && data ? waitingKeys(waiting.items(), data.unreadCount) : null;
    });
  },
  // App.tsx called restoreTheme() at startup.
  restoreTheme,
  // App.tsx called useSketches and useConnectionPrompts once: start polling and loading at startup.
  () => { inject(SketchesStore); inject(ConnectionPromptsStore); },
  // App.tsx: useAgentPresence(view), useCheckInNotifications(go) and useOffers() (polls offers and time asks app-wide).
  () => {
    const navigation = inject(NavigationService);
    injectAgentPresence(() => navigation.view() === 'review' || navigation.route().markId ? 'reviewing' : navigation.route().documentId ? 'reading' : 'idle');
    injectCheckInNotifications(path => navigation.go(path));
    inject(OffersStore);
  },
];
