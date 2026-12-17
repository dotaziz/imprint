declare module 'foliate-js/view.js' {
  export interface FoliateSection { createDocument(): Promise<Document> }
  export interface FoliateTocItem { label: string; href: string; subitems?: FoliateTocItem[] }
  export interface FoliateLocation { cfi: string; range?: Range; fraction?: number; section?: { current: number; total: number } }
  export interface FoliateRenderer extends HTMLElement {
    setStyles(css: string): void;
    getContents(): { doc: Document; index: number }[];
  }
  export class View extends HTMLElement {
    book: { sections: FoliateSection[]; toc?: FoliateTocItem[] };
    renderer: FoliateRenderer;
    lastLocation: FoliateLocation | null;
    open(book: string | Blob): Promise<void>;
    close(): void;
    init(options: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
    goTo(target: string | number): Promise<{ index: number; anchor: (doc: Document) => Range | Element } | undefined>;
    goLeft(): Promise<void>;
    goRight(): Promise<void>;
    getCFI(index: number, range?: Range): string;
    resolveCFI(cfi: string): { index: number; anchor: (doc: Document) => Range };
    resolveNavigation(target: string): { index: number } | undefined;
    addAnnotation(annotation: { value: string }, remove?: boolean): Promise<unknown>;
    deleteAnnotation(annotation: { value: string }): Promise<unknown>;
  }
}

declare module 'foliate-js/overlayer.js' {
  type Draw = (rects: DOMRectList | DOMRect[], options?: Record<string, unknown>) => SVGElement;
  export class Overlayer {
    static highlight: Draw;
    static underline: Draw;
  }
}
