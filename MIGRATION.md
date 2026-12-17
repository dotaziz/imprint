# Imprint: React 19 to Angular 22 migration contract

Every migrating agent follows this file. If something here is ambiguous, pick the reading closest to the React original's behaviour and note it in your report; do not invent a new convention.

- React original (read-only reference): `../imprint-react`. Never edit it.
- Working copy: this folder (formerly `imprint-angular`; the original React app is now `imprint-react`) (no git: never delete files outside your scope).
- `server/` and `shared/` stay Node/Express. Angular code may import types and pure helpers from `shared/`.
- **Never run `pnpm install`, `pnpm add`, `npm install`** or anything that installs. Only the foundation agent (this phase) and the integrate agent edit `package.json` dependencies. If you need a package that is not installed, stop and report it.
- Lint with `oxlint` only. No ESLint, no Prettier.

## 1. Stack (installed, pinned in package.json)

| Concern | Package | Notes |
| --- | --- | --- |
| Framework | `@angular/core` `common` `compiler` `router` `forms` `platform-browser` 22.3 | Standalone, zoneless, signals. No `zone.js`, no NgModules. |
| Build | `@angular/build` (application builder, esbuild), `@angular/cli`, `@angular/compiler-cli` 22.3, TypeScript 6.0 | |
| Headless a11y | `@angular/cdk` 22.3 (overlay, dialog, a11y, listbox, menu, drag-drop, portal, scrolling) and `@angular/aria` 22.3 (menu, tabs, toolbar, listbox, combobox, accordion, tree, grid) | Replaces `@base-ui/react`. |
| Icons | `@lucide/angular` 1.93 (official signal/zoneless successor of `lucide-angular`) | Replaces `lucide-react`. |
| Resizable panels | `angular-split` 20 | Replaces `react-resizable-panels`. |
| Markdown | `marked` 18 (GFM built in) + `marked-katex-extension` 5 + `katex` + `dompurify` | Replaces `react-markdown` / `remark-*` / `rehype-katex`. |
| Styling | Tailwind v4 via `@tailwindcss/postcss` (`.postcssrc.json`) | Same `src/components/ui.css`, same tokens in `src/theme.css`. |
| Canvas flow board | `@xyflow/react` inside a React island (see section 11) | Keeps `react`, `react-dom`, `@xyflow/react`, `lucide-react` as runtime deps. |
| Framework-agnostic, unchanged | `three`, `katex`, `markmap-*`, `pdfjs-dist`, `foliate-js`, `pyodide`, `clsx`, `tailwind-merge`, `class-variance-authority`, `ts-fsrs`, `uqr`, `zod` | Use as-is. |

Not used: `@angular/animations` (use CSS + `animate.enter`/`animate.leave`), spartan, `ngx-markdown`, `ngx-xyflow` (all absent from node_modules).

## 2. Scaffold (done by the foundation agent)

- `angular.json`: two application projects.
  - `imprint` -> `src/main.ts`, `src/index.html`, output `dist/` (what `desktop/main.mjs` and the server serve). Dev server `127.0.0.1:5173`, `/api` proxied to `http://127.0.0.1:3001` (`proxy.conf.json`).
  - `phone` -> `src/main.phone.ts`, `src/phone.html` (emitted as `phone.html`), output `dist/phone/`. Dev server port 5174.
  - Global styles: every CSS file the React tree imported is listed in `angular.json` `styles`, in the order Vite emitted them. **Never add `styles`/`styleUrl` to components** (see 3.4). New CSS goes into the feature's existing `.css` file; a brand-new CSS file must be added to `angular.json` by the shell agent (ask in your report).
  - Assets: `public/**` (includes `public/pdfjs/web/viewer.*`), plus pdfjs-dist files copied to `/pdfjs/build/` and `/pdfjs/web/{cmaps,standard_fonts,wasm,iccs}` (replaces the Vite `pdfjsViewer` plugin), plus pyodide runtime files to `/pyodide/`.
  - `allowedCommonJsDependencies` lists React packages for the canvas island.
- `tsconfig.app.json`: strict templates, `jsx: react-jsx` (only for `*.react.tsx` islands), path aliases `@/*` -> `src/*`, `imprint-plot`, `imprint-plugin` (same as Vite).
- `tsconfig.ng-check.json` + `pnpm typecheck:ng`: type-checks every `*.component.ts`, `*.directive.ts`, `*.pipe.ts`, `*.service.ts`, `*.store.ts`, `*.routes.ts`, `*.config.ts` under `src/` with full template checking, even when not yet reachable from `main.ts`. **Run it before reporting.**
- `src/app/app.config.ts`: `provideZonelessChangeDetection()`, `provideBrowserGlobalErrorListeners()`, `provideRouter(routes, withComponentInputBinding(), withInMemoryScrolling(...))`, `provideHttpClient(withFetch())`.
- `src/loaders.d.ts`: typings for esbuild import-attribute loaders (replaces Vite `?inline`, `?raw`, `?url`):
  ```ts
  import viewerStyles from './pdf-viewer.css' with { loader: 'text' }; // was ?inline
  import wasmUrl from 'pyodide/pyodide.asm.wasm' with { loader: 'file' }; // was ?url
  ```
  Pyodide's runtime is also served at `/pyodide/` (`pyodide.js`, `pyodide.asm.mjs`, `pyodide-lock.json`, `pyodide.asm.wasm`, `python_stdlib.zip`); `code-runner.ts` should `fetch('/pyodide/...')` instead of `?raw` imports.
- Scripts: `pnpm dev` (server + `ng serve imprint`), `pnpm dev:phone`, `pnpm build:web` (`ng build imprint && ng build phone`, order matters: the first build cleans `dist/`), `pnpm build` (design check + web + server), `pnpm typecheck:ng`. `pnpm typecheck` runs the root `tsc --noEmit` (server, shared, tests, packages) and `ngc`. `pnpm build:preview` builds into `.local/preview-dist` (the `preview` configuration). Vite, `vite.config.ts`, the root `index.html` and `components.json` are gone.
- Production builds: `deployUrl: "/"` makes script/style URLs absolute and there is no `<base>` (the server CSP sets `base-uri 'none'`); the router gets `APP_BASE_HREF` `/` from `app.config.ts`. Critical-CSS inlining is off because its loader is an inline script that `script-src 'self'` blocks.

## 3. Files, naming, components

### 3.1 Where files go

Port each React file **next to its original**, in the same folder, with an Angular name. Leave the React file in place; the integrate agent deletes React files at the end. Never import a `.tsx` file from Angular code (except your own `*.react.tsx` island).

| React | Angular |
| --- | --- |
| `Foo.tsx` / `foo-bar.tsx` component | `foo.component.ts` / `foo-bar.component.ts` (kebab-case), class `FooComponent` |
| Several components in one `.tsx` | One file per exported component; small private sub-components may share the file. |
| `useFoo.ts` hook with app-wide or cross-component state | `foo.store.ts`, class `FooStore`, `@Injectable({ providedIn: 'root' })` |
| `useFoo.ts` hook local to one component | `foo.ts` exporting `injectFoo(...)` (call in an injection context) |
| Pure `.ts` (api, model, paths, data helpers) | Keep the file and name. Remove React imports only if present. Same exports, same signatures. |
| Context provider (`createContext`) | `@Injectable()` service, provided in the owning component's `providers` (or root if it was app-wide). |

Templates: inline `template` when under about 40 lines; otherwise `foo.component.html` beside it with `templateUrl`. No `.spec.ts` files in this phase.

### 3.2 Component rules

- Standalone only (the default: do not write `standalone: true`). `changeDetection: ChangeDetectionStrategy.OnPush` always.
- `inject()` for DI, never constructor parameters.
- Inputs: `input()`, `input.required()`, with `transform: booleanAttribute` / `numberAttribute` for HTML-ish flags. Outputs: `output()`. Two-way controlled values (`value` + `onValueChange`, `open` + `onOpenChange`, `checked` + `onCheckedChange`): `model()` named `value` / `open` / `checked`, used as `[(open)]="isOpen"`.
- Prop name mapping: React prop names stay the same (camelCase). Callback props `onFoo` become `output()` named `foo` (drop `on`, lower-case first letter), except these, which would collide with DOM events:
  `onClick` -> no output, use native `(click)` on the host; `onChange`/`onValueChange`/`onInput` -> `model()` `value` (event `valueChange`); `onSelect` -> `selected`; `onSubmit` -> `submitted`; `onToggle` -> `toggled`; `onClose` -> `closed`; `onFocus`/`onBlur` -> native events.
- `ReactNode` props: a string input when every caller passes text; otherwise a content slot `<ng-content select="[slot=name]" />`, filled as `<span slot="actions">...</span>`. `children` -> default `<ng-content />`. Render-prop / per-item templates -> `input<TemplateRef<Ctx>>()` + `ngTemplateOutlet`.
- Template syntax: `@if`, `@for (x of xs; track x.id)`, `@switch`, `@let`, `@defer`. No `*ngIf`/`*ngFor`, no `NgClass`/`NgStyle`: use `[class]`, `[class.foo]`, `[style.prop]`.
- Host metadata (`host: { '[class.x]': ..., '(keydown)': ... }`) instead of `@HostBinding`/`@HostListener`.
- DOM refs: `viewChild()`, `viewChildren()`, `contentChildren()` (signals). `ElementRef` via `inject(ElementRef)` for the host.
- Zoneless: anything that must re-render must be a signal. Plain fields mutated in timers or callbacks will not update the view.

### 3.3 DOM and CSS parity (important)

The CSS (shell.css, ui.css, feature css) targets the React DOM, including child combinators (`>`), `:first-child`, `:has()`, and grid/flex layouts. Angular adds a host element per component, so:

1. **Prefer attribute selectors** so the host *is* the React root element: `button[appUiButton]`, `header[appPageHeader]`, `section[appUiCard]`, `div[appFooRow]`. This is the default for anything that rendered a single root element.
2. If you need an element selector, put the React root element's classes/attributes on the host (`host: { class: 'markdown', 'data-slot': 'x', style: 'display: block' }`) so the depth and classes match. Give the host the `display` the React root had (custom elements are `inline` by default).
3. Use `display: contents` (via `host: { style: 'display: contents' }`) only for pure logic wrappers that rendered a fragment.
4. Keep every class name, `data-*` attribute, `role`, `aria-*`, `id`, and text exactly as React rendered them. Base UI-style state attributes used by the CSS must be reproduced by the primitives: `data-open`, `data-closed`, `data-starting-style`, `data-ending-style`, `data-checked`, `data-disabled`, `data-highlighted`, `data-selected`, `data-side`, `data-state`, `data-popup-open`, `data-indeterminate`.

### 3.4 Styles

- No component `styles`/`styleUrl` and no `ViewEncapsulation` changes: all CSS is global (listed in `angular.json`), as in React. This keeps class names and `scripts/check-design-tokens.mjs` working.
- Use design tokens from `src/theme.css` only; `pnpm design:check` must pass. No colour/radius/duration literals in CSS or inline styles.
- Tailwind utility classes keep working (Tailwind scans all project sources).
- `cn()` stays in `src/lib/utils.ts` (`clsx` + `tailwind-merge`), used in components to compute `[class]`. `cva` (`class-variance-authority`) stays for variant maps (e.g. `buttonVariants`).

## 4. React to Angular mapping

| React | Angular |
| --- | --- |
| `useState(x)` | `signal(x)`; read `s()`, write `s.set()` / `s.update()` |
| `useMemo(() => f(a, b), [a, b])` | `computed(() => f(a(), b()))` |
| `useCallback` | plain method or arrow property |
| `useRef` (mutable value) | plain class field (not rendered) |
| `useRef` (DOM element) | `viewChild<ElementRef<T>>('ref')` / `viewChild.required` |
| `useEffect(() => ..., [deps])` syncing with outside world | `effect((onCleanup) => { ...; onCleanup(...) })` in the constructor/field initializer; read the deps as signals inside it. Wrap reads that must not be deps in `untracked()`. |
| `useEffect(..., [])` (mount) / cleanup | `afterNextRender()` for DOM work, or constructor + `inject(DestroyRef).onDestroy(...)` |
| `useLayoutEffect` / measuring DOM | `afterRenderEffect()` or `afterNextRender()` |
| Window/document listeners | `host: { '(window:keydown)': 'onKey($event)' }` or `addEventListener` + `DestroyRef.onDestroy` removal |
| Async loading with `active` flag | `resource({ params: () => ..., loader: ({ params, abortSignal }) => api(...) })` (see section 6) or an effect with `onCleanup` cancel flag |
| `useContext(Ctx)` | `inject(CtxService)` |
| Props passed down from `App.tsx` (`library`, `organize`, `learning`, settings ...) | `inject(LibraryStore)` etc. directly where used (stop prop-drilling) |
| `key={id}` to reset a subtree | `@for ... track id`, or wrap in `@for (k of [id]; track k)` to force re-creation |
| `memo` | not needed (OnPush + signals) |
| `lazy()` + `Suspense` | `@defer (on viewport/idle) { ... } @placeholder { ... }` or `loadComponent` |
| `createPortal` | CDK `Overlay` / `Dialog` (primitives already do it) |
| `dangerouslySetInnerHTML` | `[innerHTML]` with sanitized HTML (see section 9) |
| `React.StrictMode` | nothing |

**Store API rule (so agents can code against each other's stores before they exist):** a hook `useFoo()` returning `{ data, loading, error, refresh, save }` becomes `FooStore` with the **same member names**: each state value becomes a readonly `Signal` (`readonly data = this._data.asReadonly()` or `computed`), each function stays a method with the same parameters and return type. Consumers translate `foo.data` to `foo.data()` and keep calling `foo.save(x)`. Hooks that took arguments (`useFoo(enabled, id)`) take them as signal inputs via an `init`/`connect(...)` method or become component-local `injectFoo(() => enabled(), () => id())`; document which in a top-of-file comment.

## 5. Routing

Angular Router replaces react-router. The route table, paths, query params, redirects and retired links stay exactly as in `src/app/routes.ts`.

- `src/app/routes.ts` stays a pure module with the same exports (`readRoute`, `AppRoute`, `View`, `labels`, `sectionPaths`, `workspacePath`, `areaPath`, `practicePath`, `pretestPath`, `tagPracticePath`, `offerPath`, `withPreview`, ...). The shell agent replaces `matchRoutes` with a small local matcher.
- `src/app/app.routes.ts` (done): `[{ path: '**', component: ImprintComponent }]`, rendered in `AppComponent`'s `<router-outlet>`. `ImprintComponent` (`src/imprint.component.ts`, the App.tsx port) is reused across navigations and switches views with `@switch (view())`. Redirects (`/chat`, `/practice`, retired `/study/*` etc.) are applied exactly like `readRoute().redirect`.
- **Feature views are not in the route table.** Because feature components do not exist yet, the shell renders each view through `<app-feature-slot name="view:…">` and feature agents register the lazy loader in **`src/app/feature-registry.ts`** (the one shared file feature agents edit in `src/app`; see section 14). Each loader is a dynamic `import()`, so views are code-split like React's lazy views.
- `RouteState` service (shell, `src/app/route-state.service.ts`): `readonly route: Signal<AppRoute>` derived from the router URL, plus `readonly location: Signal<{ pathname, search }>` and `navigationType: Signal<'push' | 'pop' | 'replace'>`.
- Views receive what React passed as props as `input()`s from the shell. Deeper components read `inject(RouteState).route()`.
- Navigation: `inject(Router).navigateByUrl(path, { replaceUrl })` (was `useNavigate`). Query params: read from `route()`/`location()`, write with `navigateByUrl` (was `useSearchParams`).
- `AppLink` -> `a[appLink]` directive/component (see section 8), applies `withPreview` and button variant classes.

## 6. API and data fetching

- `src/lib/api.ts` (`requestJson`, `api`, `post`, `errorText`) is framework-agnostic and stays the single way to call `/api/*`: same URLs, methods, bodies, timeouts, error messages. Feature `*-api.ts` modules stay as they are.
- Reads bound to UI: `resource()` with `params` + `loader` passing `abortSignal`:
  ```ts
  readonly item = resource({
    params: () => ({ id: this.id() }),
    loader: ({ params, abortSignal }) => api<Item>('/api/items/' + encodeURIComponent(params.id), { signal: abortSignal }),
  });
  // template: @if (item.error()) { <p class="inline-error" role="alert">{{ errorText(item.error()) }}</p> }
  ```
- Mutations: store/component methods returning `Promise`, always `try/catch` and set an `error` signal shown with the same element/class React used (`.inline-error`, `Alert`). No silent failures.
- Streaming (SSE, `ReadableStream` readers) keeps the original `fetch` code; write chunks into signals.
- `HttpClient` is provided (`withFetch()`) but do not mix it with `api.ts` inside one service; default to `api.ts` for parity.
- Polling/timers: `setInterval` + `DestroyRef.onDestroy(clearInterval)`; state in signals.

## 7. Keyboard shortcuts

Keep every shortcut and its guard identical (`isTypingTarget`, `event.defaultPrevented`, `isComposing`, mod = meta or ctrl, leader keys). Pure helpers `keyLabel`, `ariaKeyShortcuts`, `matchesShortcut`, `isTypingTarget` live in `src/components/ui/kbd.ts` (shell). App-wide shortcuts are owned by the shell (`useShortcuts` -> `ShortcutsService`); feature shortcuts register in their component with `host: { '(window:keydown)': ... }` or an injected listener with `DestroyRef` cleanup.

## 8. Shared UI primitives (shell+ui agent builds; feature agents code against these now)

Built on `@angular/cdk` and `@angular/aria`, rendering the same classes/`data-*` as the React shadcn/Base UI versions (section 3.3). Files: `src/components/ui/<name>.component.ts` (or `.directive.ts`). Import the class named below.

| React | Angular selector / class | API |
| --- | --- | --- |
| `Button`, `buttonVariants` | `button[appUiButton]`, `a[appUiButton]` / `UiButtonComponent`; `buttonVariants` stays in `button-variants.ts` | inputs `variant: 'primary'\|'secondary'\|'outline'\|'destructive'\|'ghost'\|'icon'\|'plain'` (default primary), `size: 'default'\|'sm'\|'lg'\|'icon'`, `loading`, `disabled`, `type` (default `button`). Native `(click)`. |
| `AppLink` | `a[appLink]` / `AppLinkComponent` (`src/components/app-link.component.ts`) | `appLink` (path, required), `variant` (default plain), `size`, `replace`. |
| `Card` | `[appUiCard]` on `div`/`section`/`article` / `UiCardDirective` | `tint?: CourseTint`. |
| `Badge`, `CourseDot` | `span[appUiBadge]` / `UiBadgeComponent`; `span[appUiCourseDot]` / `UiCourseDotDirective` | badge: `tone: 'neutral'\|'accent'\|'success'\|'danger'\|'course'`, `tint`; dot: `tint` (required). |
| `Alert` | `div[appUiAlert]` / `UiAlertComponent` | `variant: 'default'\|'destructive'`, `dismissible`, `dismissLabel`; output `dismiss`. |
| `Input`, `Textarea` | `input[appUiInput]`, `textarea[appUiTextarea]` / directives | Adds `ui-input`/`ui-textarea` + `data-slot`. Bind `[value]` + `(input)` or `[(ngModel)]`. |
| `Checkbox` | `app-ui-checkbox` / `UiCheckboxComponent` | `[(checked)]`, `indeterminate`, `disabled`, `ariaLabel`. |
| `Slider` | `app-ui-slider` / `UiSliderComponent` | `[(value)]`, `min`, `max`, `step`, `label` (required), `valueText?: (v: number) => string`, `disabled`. |
| `Progress` | `app-ui-progress` / `UiProgressComponent` | `value: number \| null`, `max` (100), `label` (required), `valueText`, `showLabel`. |
| `ReadingLine` | `app-ui-reading-line` / `UiReadingLineComponent` | `value`, `max`, `label`, `valueText`, `size: 'thin'\|'default'`, `from`. |
| `SegmentedControl`, `ChoiceButtons` | `app-ui-segmented-control`, `app-ui-choice-buttons` | `options: SegmentedOption<V>[]`, `[(value)]`, `size: 'default'\|'large'`, `shortcuts`, `disabled`, `readOnly`, `ariaLabel`. Choice: size large, shortcuts on, `data-variant="choice"`. |
| `Select` (+ composed `SelectRoot/Trigger/Content/Group/Item`) | `app-ui-select` / `UiSelectComponent` | `[(value)]`, `options: SelectOption[]` or `groups: { label?: string; options: SelectOption[] }[]`, `compact`, `disabled`, `id`, `name`, `ariaLabel`, `ariaLabelledby`, `triggerClass`. `SelectOption = { value; label; disabled?; badge? }`. |
| `Dialog*` | `app-ui-dialog` / `UiDialogComponent` + `[appUiDialogTitle]`, `[appUiDialogDescription]`, `[appUiDialogHeader]`, `[appUiDialogFooter]`, `[appUiDialogClose]` | `[(open)]`, `panelClass` (was `DialogContent className`), `showCloseButton` (true), `ariaLabel`. Content projected; rendered in a CDK overlay with focus trap, Escape and backdrop close. Triggers are ordinary buttons that set `open`. |
| `Sheet*` | `app-ui-sheet` / `UiSheetComponent` + `[appUiSheetTitle]`, `[appUiSheetClose]` | `[(open)]`, `side: 'right'\|'left'\|'bottom'`, `panelClass`, `showCloseButton`. |
| `Tooltip*` | `[appUiTooltip]` / `UiTooltipDirective` | `appUiTooltip: string \| TemplateRef`, `tooltipSide` (top), `tooltipAlign` (center), `tooltipOffset` (6), `tooltipClass`. |
| `Menu*` | `[appUiMenuTrigger]` + `app-ui-menu` + `button[appUiMenuItem]`, `button[appUiMenuCheckboxItem]`, `[appUiMenuLabel]`, `app-ui-menu-separator`, `[appUiMenuGroup]` | trigger: `appUiMenuTrigger: TemplateRef` (an `<ng-template>` holding `<app-ui-menu>`); menu: `side` (top), `align` (start), `menuClass`; item: native `(click)`, `disabled`; checkbox item `[(checked)]`. |
| `Tabs*` | `app-ui-tabs` + `app-ui-tabs-list` + `button[appUiTab]` + `app-ui-tab-panel` | tabs: `[(value)]`; tab/panel: `value` (required). |
| `Toolbar*` | `div[appUiToolbar]`, `[appUiToolbarGroup]`, `app-ui-toolbar-separator`, `app-ui-toolbar-spacer`, `button[appUiToolbarButton]`, `input[appUiToolbarInput]` | toolbar button: `variant` (ghost), `size`, `loading`. Roving focus via `@angular/aria/toolbar`. |
| `Kbd`, `Shortcut` | `kbd[appUiKbd]`, `app-ui-shortcut` | shortcut: `keys: readonly string[]`. Helpers in `kbd.ts`. |
| `Breadcrumb` | `nav[appUiBreadcrumb]` / `UiBreadcrumbComponent` | `items: readonly BreadcrumbItem[]` with `label: string`, `to?`, `onClick?`, `tint?`; `ariaLabel`. |
| `EmptyState` | `section[appUiEmptyState]` / `UiEmptyStateComponent` | `title` (string), `data` (string); slots `[slot=icon]` (default Imprint mark), `[slot=action]`, default content = meta. |
| `FileUpload` | `app-ui-file-upload` | `label`, `accept`, `filename`, `disabled`; output `file: File`; default content = button text. |
| `CommandPalette`, `useCommandPaletteShortcut` | `app-ui-command-palette` / `UiCommandPaletteComponent`; `commandPaletteShortcut(toggle, keys?)` inject function | `[(open)]`, `commands: readonly Command[]`, `label`, `placeholder`, `scope?: { label: string; onClear(): void }`; output `queryChange`. `Command.icon` is a Lucide icon (`LucideIconInput`); `content`/`detail` are `string \| TemplateRef`. |
| `ImprintLoader`, `ImprintMark`, `ImprintIcon`, `ImprintDot`, `ImprintWordmark` | `app-ui-imprint-loader`, `app-ui-imprint-mark`, `app-ui-imprint-icon`, `app-ui-imprint-dot`, `app-ui-imprint-wordmark` (host `display: inline-flex`) | same props as React (`size`, `label`, `className` -> `class`, `animate`, `height`, `drawOnHover`, `title`). |
| `ResizablePanelGroup/Panel/Handle` | use `angular-split` directly: `<as-split class="ui-resizable-group" direction="horizontal" unit="percent" [gutterSize]="..." (dragEnd)="...">` + `<as-split-area [size]="..." [minSize]="...">` | Shell agent styles `.as-split-gutter` like `.ui-resizable-handle` in `ui.css` and sets defaults via `provideAngularSplitOptions`. Persist sizes from `(dragEnd)` the same way the React code persisted layouts. |
| `PageHeader` | `header[appPageHeader]` / `PageHeaderComponent` (`src/components/page-header.component.ts`) | `title` (string); slots `[slot=lead]`, `[slot=actions]`, `[slot=sub]`. |
| `ChatMessage`, `ChatWaiting`, `ChatComposer` | `div[appChatMessage]`, `app-chat-waiting`, `app-chat-composer` (`src/components/chat.component.ts`) | same props; `ChatComposer` `value`/`onChange` -> `[(value)]`, `onSend` -> `send`; `details` is a `TemplateRef` (+ `detailsContext`); composer slots `[beforeInput]`, `[actions]`; `attachmentItems: TemplateRef`; `capture: ComposerCaptureLike`; methods `focus()`, `textarea()`. |
| `MainConversation`, `ProposalCard` (Learning.tsx) | `div[appMainConversation]` (`src/main-conversation.component.ts`), `article[appProposalCard]` (`src/proposal-card.component.ts`) | Views should not use MainConversation directly: render **`<app-conversation-thread [workspaceId]="id" />`** (`src/app/conversation-thread.component.ts`, App's `conversation(workspaceId?)`), which adds Waiting/Pick up/time asks/upload. Proposal card: `proposal`, `refresh`, `discuss` inputs. |
| `useTopBar`, `useNarrow`, `showConversationEvent` (top-bar.tsx) | `injectTopBar(() => ({ title?, up?, actions?: TemplateRef }))`, `injectNarrow()`, `showConversationEvent` from `src/app/top-bar.service.ts` | `title` is a string. |
| `revealInPlaces`, `unsortedCount` (Explorer.tsx) | same names from `src/app/explorer.component.ts` | `unsortedCount` takes `{ data, uploads }` signals (a `ShellLibrary`). |
| `useNavigation`, `useRouteState`, `useAppState`, `useTabs`, `useShortcuts`, `useRecentWorkspaces`, `usePageScroll` | `NavigationService`, `RouteState` (+ `ImprintComponent`), `AppStateStore`, `TabsStore`, `ShortcutsService` (+ `sectionKeys`, `placesKeys`), `injectRecentWorkspaces`, `injectPageScroll` in `src/app/` | `AppStateStore` also holds App's `actionError` / `setActionError`. `AppContext` (`src/app/app-context.service.ts`) holds what App derived: `readingDocument`, `currentWorkspaceId`, `currentWorkspace`, `currentArea`, `recents`, `homeConversationId`, `ask(q)`, `openChat(text)`, `openHomeConversation(id?)`. |
| `useLearning`, `learningApi`, `learningError`, `PendingMainMessage` | `LearningStore` (`src/learning.store.ts`); pure helpers in `src/learning-api.ts` | |
| `useCamera` | `src/camera.ts` | |
| `OnboardingConversation`, `PersonalizationSettings` … (Personalization.tsx) | `app-onboarding-conversation`, `app-personalization-settings`, `-documents`, `-memories`, `-card` (`src/personalization.component.ts`) | |
| `PhotoSet`, `PhotoViewer`, `usePhotoViewer` (components/study/photos.tsx) | `app-photo-set`, `app-snapshot`, `app-photo-viewer` (`#viewer` then `viewer.openPhoto($event)`) | |
| `useChatPhotos`, `readPhoto`, `ChatPhotos`, `PhotoCapture` | `injectChatPhotos(() => key)`, `readPhoto` (`src/components/photos/chat-photos.ts`), `app-photo-draft`, `app-photo-actions`, `src/components/photos/photo-capture.component.ts` | |
| `usePlotAsk` / `PlotAskContext` | `plotAsk(...)` + `PLOT_ASK` token (`src/components/plot/plot-ask.ts`) | |
| `Markdown` | `app-markdown` (host gets `class="markdown"`, `display: block`) / `MarkdownComponent` (`src/markdown.component.ts`) | `source: string` (was children), `workspaceLinks` (true). |
| `PlotBlock` | `app-plot-block` (`src/components/plot/`) | `source`. Lazy via `@defer`. |

Icons: `import { LucideCamera } from '@lucide/angular';` then `<svg lucideCamera [size]="16" />`. React `<X size={17} />` -> `<svg lucideX [size]="17" />`. For icons passed as data (nav items, commands), store the class (`icon: LucideHouse`) and render `<svg [lucideIcon]="item.icon" [size]="18" />`. Keep the same icon, size, strokeWidth, aria attributes. Icons are SVG roots, so `button > svg` CSS still matches.

Animations: reproduce Base UI's `data-starting-style`/`data-ending-style` attributes in the primitives so the existing CSS transitions work; elsewhere use plain CSS or Angular's `animate.enter`/`animate.leave` template attributes. Durations come from tokens.

## 9. Markdown pipeline (shell agent implements `MarkdownComponent`)

Parity with `src/Markdown.tsx`:

1. `normalizeMathDelimiters(source)` (pure, moved to `src/markdown.ts` unchanged) runs first.
2. `new Marked({ gfm: true })` with `markedKatex({ throwOnError: false, nonStandard: true })` (inline `$..$`, display `$$..$$`, matching remark-math + rehype-katex).
3. Raw HTML in the source is **escaped**, never rendered (react-markdown dropped it): override the `html` renderer to escape.
4. Renderer overrides: tables wrapped in `<div class="markdown-table" role="region" aria-label="Table" tabindex="0">`; external links get `target="_blank" rel="noopener noreferrer"`; workspace document links (`workspaceDocumentPath(href)` non-null) render as `<button class="ui-button ui-button-plain workspace-document-link" data-workspace-path=...>` (or `<span title=path>` when `workspaceLinks` is false) and a click handler on the host opens the workspace-document dialog.
5. Sanitize the HTML with DOMPurify (allow KaTeX MathML + `style`, `data-*`, `aria-*`), then `DomSanitizer.bypassSecurityTrustHtml` (Angular's own sanitizer strips KaTeX inline styles).
6. Fenced blocks are components, not HTML: lex with `marked.lexer`, render the top-level token list with `@for (block of blocks(); track $index)`: `code` tokens with lang `plot` -> `<div class="plot-block" [attr.data-plot-source]="...">` containing `@defer { <app-plot-block [source]="..."/> } @placeholder { <div class="plot-placeholder"></div> }`; code tokens whose lang is owned by a running plugin -> `app-plugin-block` (features/plugins); everything else -> `marked.parser([token])` HTML. Block identity is stable across streaming updates so plots and plugin frames survive.

## 10. Phone entry

`src/main.phone.ts` bootstraps `PhoneRootComponent` (`src/phone/phone-root.component.ts`) with `phoneConfig` (no router). Build output `dist/phone/phone.html` + its hashed files. Done: `server/devices-lan.ts` serves `dist/phone/phone.html` at `/` and, at their own paths, exactly the files present under `dist/phone/` (scripts, CSS, `fonts/`, `favicon.svg`); the Vite manifest walk is gone. `phone.html` itself is reachable only at `/`.

## 11. Canvas flow board decision: React island for `@xyflow/react`

Options weighed: `ngx-xyflow` (community port, removed from node_modules, lags the React API, no guarantee for custom nodes, edge handles, `useNodesState` semantics) versus keeping `@xyflow/react` 13 mounted inside one Angular host component.

**Decision: React island.** It is the more robust choice: identical library version, behaviour, CSS (`@xyflow/react/dist/base.css` is already a global style) and drag/zoom/selection semantics, with no port of 350+ lines of tuned canvas logic. The cost (React + react-dom, ~140 kB) is paid only when the canvas is shown because the host is `@defer`-loaded. Verified: the Angular build compiles `.tsx` + `react-dom/client` + `@xyflow/react` fine (CommonJS warnings silenced via `allowedCommonJsDependencies`).

Rules for the canvas (features/canvas owner):
- `canvas-board.react.tsx`: the React tree (ReactFlow, custom nodes). It must not import anything from `src/components/**` or other Angular code; use plain elements with the same classes (`ui-button ui-button-ghost`, etc.) and `lucide-react` icons. Navigation and app actions arrive as callback props.
- `canvas-board.component.ts`: `app-canvas-board`, a host element (`display: block`, same class as the React root) that `createRoot(host)` once in `afterNextRender`, re-renders via an `effect()` whenever its input signals change (`root.render(createElement(CanvasBoard, props))`), passes callbacks that call Angular services/Router, and `root.unmount()` in `DestroyRef.onDestroy`.
- Keep the island small: data loading/saving (`useCanvas`, `canvas-api.ts`) moves to Angular (`CanvasStore`), the island only renders and emits changes.
- The integrate agent must **keep** `react`, `react-dom`, `@xyflow/react`, `lucide-react`, `@types/react`, `@types/react-dom` and remove the other React-only packages (`@base-ui/react`, `react-router`, `react-markdown`, `remark-*`, `rehype-katex`, `react-resizable-panels`, `@vitejs/plugin-react`, `vite`, `@tailwindcss/vite`).

The knowledge map (`features/map`) and outline map (`features/outline`, markmap) are plain DOM/SVG and are ported natively to Angular (markmap-view is framework-agnostic; mount it in `afterNextRender`).

## 12. Ownership

| Agent | Owns (may create/edit) |
| --- | --- |
| foundation (done) | `package.json` deps in this phase, `angular.json`, `tsconfig.app.json`, `tsconfig.ng-check.json`, `.postcssrc.json`, `proxy.conf.json`, `src/loaders.d.ts`, `MIGRATION.md` |
| shell + ui | `src/*.ts(x)` root files (`main.ts`, `main.phone.ts`, `App.tsx`, `Learning.tsx`, `Markdown.tsx`, `Personalization.tsx`, `storage.ts`, `useCamera.ts`, `useLearning.ts`, ...), `src/index.html`, `src/phone.html`, `src/app/**`, `src/components/**` (incl. `ui`, `photos`, `plot`, `study`), `src/lib/**`, `src/phone/**`, global CSS registration in `angular.json` `styles` |
| feature agents | `src/features/<group>/**` per assignment only |
| integrate | `package.json` cleanup (deps and scripts), `vite.config.ts` removal, root `index.html` removal, `desktop/`, `scripts/`, `tests/`, `packages/`, `.oxlintrc.json`, `server/devices-lan.ts` phone serving change (section 10), deleting ported React files |

If you need something outside your ownership (a new primitive input, a store member, a global CSS file), code against the API in this file, and list the request in your report instead of editing the other agent's files.

## 14. Shell ports and the feature registry (shell is done; feature agents read this)

The React shell files in `src/*.tsx`, `src/app`, `src/components`, `src/lib`, `src/phone` are ported **and deleted**. Features still importing them (`../../Markdown`, `../../useLearning`, `../../useCamera`, `../../Personalization`, `../../app/top-bar`, ...) must switch to the Angular names in section 8.

- **`src/app/feature-registry.ts`** is the only file in `src/app` feature agents edit. Add your lines, do not touch others':
  - `featureViews[slot] = () => import('../features/x/x.component').then(m => m.XComponent)`. The slot names and the inputs the frame passes are listed in that file's header comment (e.g. `view:workspace` gets `workspace`, `area`; `view:review` gets `courseId`, `tag`, `pretest`, `startNow` or `mark`; `dialog:name` gets `open`, `heading`, `label`, `submit` and listens to output `openChange`). Declare those names as `input()`s; extra keys are ignored. Callbacks arrive as function inputs.
  - `featureProviders`: bind your store to a port, e.g. `{ provide: SHELL_LIBRARY, useExisting: LibraryStore }`. They are added to `appConfig`.
  - `featureEffects`: functions run once in `ImprintComponent`'s injection context for app-wide hooks React called in App.tsx (`restoreTheme`, `useAgentPresence`, `useCheckInNotifications`, `useWaitingNotifications`).
- **Ports** (`src/app/shell-ports.ts`), each with a working empty default: `SHELL_LIBRARY` (`data`, `uploads`, `refresh`, `createCourse`, `createWorkspace`), `SHELL_PRACTICE` (`due`), `SHELL_MAP` (`unlocked`, `check(trigger)`), `SHELL_WAITING` (`count`), `SHELL_PLUGINS` (`viewTitle`, `commands`, `ownsLanguage`), `SHELL_SEARCH` (`lead`, `tail`, `setQuery`, `configure`), `SHELL_UPLOAD` (`pick(workspaceId)`, `error`, `setError`; the store owns its hidden file input), `SHELL_CONVERSATION_CARDS` (`organize(ids)`, `prompts(ids)` -> `'cards' | 'hidden' | 'text'`), `COMPOSER_CAPTURE` (factory returning `ComposerCaptureLike`; default photos only). Stores satisfy them structurally via the Store API rule.
- `<app-feature-slot name inputs outputs key>` inserts the component as its next sibling (host `display: contents`), so CSS sees it where React rendered it. `key` recreates it (React `key`).
- `tsconfig.app.json`: `noImplicitReturns` was removed (the React config did not have it, and `shared/photos.ts` fails it).

## 13. Definition of done (every agent)

1. Every React file in your scope has an Angular counterpart with the same behaviour, routes, API calls, shortcuts, classes and text.
2. `pnpm typecheck:ng` passes (it covers files not yet wired into `main.ts`).
3. `pnpm exec ng build imprint` passes (and `phone` if you touched it).
4. `pnpm exec oxlint <your paths>` is clean; `pnpm design:check` passes.
5. Report: files created, deviations from React behaviour (if any), requests to other owners, missing packages.
