import type { ScannedLine, ScannedPage } from '../../../shared/library';
import { scanContent, type TextContent, type TextPage } from './scan-content';
import type { ViewerApp, ViewerWindow } from './pdf-viewer';

/** The text of scanned pages, given to the viewer as if it were in the file. */
export class ScanText {
  private readonly pages = new Map<number, ScannedLine[]>();
  /** How many pages have been fetched, blank ones included. */
  private fetched = 0;

  constructor(private readonly win: ViewerWindow, private readonly app: ViewerApp) {
    const load = app.load.bind(app);
    app.load = document => { this.attach(document); return load(document); };
  }

  get count() { return this.fetched; }

  /** Pages already on screen are drawn again so their new text can be selected. */
  add(scans: ScannedPage[]) {
    this.fetched += scans.length;
    let drawn = false;
    for (const { page, lines } of scans) {
      if (!lines.length) continue;
      this.pages.set(page, lines);
      const view = this.app.pdfViewer.getPageView(page - 1);
      if (view?.renderingState) { view.reset(); drawn = true; }
    }
    if (drawn) this.app.pdfViewer.update();
    // The find bar keeps the text of pages it has searched.
    if (scans.length && this.app.pdfDocument) this.app.findController?.setDocument(this.app.pdfDocument);
  }

  private attach(document: object) {
    const source = document as { getPage(page: number): Promise<TextPage> };
    const getPage = source.getPage.bind(source), known = new WeakSet<TextPage>();
    source.getPage = async number => {
      const page = await getPage(number);
      if (known.has(page)) return page;
      known.add(page);
      const stream = page.streamTextContent.bind(page), content = page.getTextContent.bind(page), { win } = this;
      const scanned = () => { const lines = this.pages.get(number); return lines && scanContent(lines, page.getViewport({ scale: 1 })); };
      page.streamTextContent = options => {
        const text = scanned();
        return text ? new win.ReadableStream<TextContent>({ start: controller => { controller.enqueue(text); controller.close(); } }) : stream(options);
      };
      page.getTextContent = async options => scanned() ?? content(options);
      return page;
    };
  }
}
