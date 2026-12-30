import type { PDFDocumentProxy } from 'pdfjs-dist';
import fontStyles from '../../fonts.css' with { loader: 'text' };
import themeTokens from '../../theme.css' with { loader: 'text' };
import viewerStyles from './pdf-viewer.css' with { loader: 'text' };

/** pdf.js's generic viewer (public/pdfjs/web), run in a same-origin frame. */
export const VIEWER_URL = '/pdfjs/web/viewer.html';

export const EditorMode = { none: 0, freeText: 3, highlight: 9 } as const;

type Listener = (event: never) => void;
export interface EventBus {
  on(name: string, listener: Listener): void;
  off(name: string, listener: Listener): void;
  dispatch(name: string, data: object): void;
}
export interface PageView {
  /** 0 until the page has started drawing. */
  renderingState: number;
  reset(): void;
  div: HTMLDivElement;
  viewport: { convertToPdfPoint(x: number, y: number): number[] };
  pdfPage?: { view: number[]; getAnnotations(): Promise<Record<string, unknown>[]> };
}
export interface Serialized { id?: string | null; [key: string]: unknown }
export interface AnnotationStorage {
  serializable: { map: Map<string, Serialized> | null; hash: string };
  setValue(key: string, value: unknown): void;
}
export interface Editor {
  x: number; y: number;
  serialize(...args: unknown[]): Serialized | null;
  fixAndSetPosition(): void;
}
export interface EditorLayer {
  deserialize(data: object): Promise<Editor | null>;
  add(editor: Editor): void;
}
export interface EditorManager {
  getMode(): number;
  getLayer(pageIndex: number): EditorLayer | undefined;
  highlightSelection(method?: string, comment?: boolean): void;
  getEditors(pageIndex: number): Iterable<{ serialize(isForCopying?: boolean): { annotationType?: number; rect?: number[] } | null }>;
}
export interface ViewerApp {
  initializedPromise: Promise<void>;
  initialBookmark: string | null;
  open(args: { url: string }): Promise<void>;
  /** Called by open() with the parsed document, before any page is drawn. */
  load(document: object): unknown;
  pdfDocument: (PDFDocumentProxy & { annotationStorage: AnnotationStorage }) | null;
  pdfViewer: {
    currentPageNumber: number; pagesCount: number; currentScale: number; currentScaleValue: string;
    getPageView(index: number): PageView | undefined;
    update(): void;
    scrollPageIntoView(params: { pageNumber: number; destArray?: unknown[] }): void;
  };
  pdfLinkService: { goToDestination(dest: string | unknown[]): Promise<void> };
  eventBus: EventBus;
  findController?: { setDocument(document: object): void } | null;
  zoomIn(): void;
  zoomOut(): void;
  pdfSidebar?: { close(): void } | null;
  findBar?: { open(): void; close(): void } | null;
}
export interface ViewerWindow extends Window {
  ReadableStream: typeof ReadableStream;
  PDFViewerApplication: ViewerApp;
  PDFViewerApplicationOptions: { set(name: string, value: unknown): void };
  pdfjsLib: typeof import('pdfjs-dist');
}

/** Highlights are saved into the PDF and drawn on white pages in either theme, so they take the light theme's colour. */
function paperHighlight() {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(themeTokens);
  const root = [...sheet.cssRules].find((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && rule.selectorText === ':root');
  return root?.style.getPropertyValue('--imprint-highlight').trim();
}

/** Applied on "webviewerloaded", before the viewer reads its options. */
export function configureViewer(options: ViewerWindow['PDFViewerApplicationOptions']) {
  const highlight = paperHighlight();
  const values: [string, unknown][] = [
    ...highlight ? [['highlightEditorColors', `imprint=${highlight}`] as [string, unknown]] : [],
    ['sidebarViewOnLoad', 0],
    ['disablePreferences', true], ['defaultUrl', ''], ['disableHistory', true], ['localeProperties', { lang: 'en-US' }],
    ['isEvalSupported', false], ['enableScripting', false], ['externalLinkTarget', 2],
    ['annotationEditorMode', EditorMode.none], ['enableComment', true], ['enableSignatureEditor', true], ['enableHighlightFloatingButton', false],
    ['enableAltText', false], ['enableGuessAltText', false], ['enableAltTextModelDownload', false], ['enableNewAltTextWhenAddingImage', false],
  ];
  for (const [name, value] of values) options.set(name, value);
}

/** Copies Imprint's tokens and colour scheme into the viewer, so its chrome follows the app's theme. */
export function applyTheme(frame: Document) {
  const source = getComputedStyle(document.documentElement);
  const root = frame.documentElement;
  for (let index = 0; index < source.length; index++) {
    const name = source[index];
    if (name.startsWith('--imprint-')) root.style.setProperty(name, source.getPropertyValue(name));
  }
  root.style.setProperty('color-scheme', source.colorScheme);
  if (frame.getElementById('imprint-viewer-theme')) return;
  const style = frame.createElement('style');
  style.id = 'imprint-viewer-theme';
  style.textContent = fontStyles + viewerStyles;
  frame.head.append(style);
}

export function isTypingIn(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  return !!element?.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, select, [contenteditable=""], [contenteditable=true], [role=textbox]');
}
