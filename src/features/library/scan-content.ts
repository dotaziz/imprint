import type { ScannedLine } from '../../../shared/library';

interface Viewport { width: number; height: number; convertToPdfPoint(x: number, y: number): number[] }
interface TextItem { str: string; dir: string; transform: number[]; width: number; height: number; fontName: string; hasEOL: boolean }
export interface TextContent { items: TextItem[]; styles: Record<string, object>; lang: null }
export interface TextPage {
  getViewport(options: { scale: number }): Viewport;
  streamTextContent(options?: object): ReadableStream<TextContent>;
  getTextContent(options?: object): Promise<TextContent>;
}

const FONT = 'scan';
/** Where letters stand within a recognised line's box, from its top. */
const BASELINE = 0.78, LETTERS = 0.85;

/** Recognised lines in the form pdf.js reports a page's own text, so its selection, copy and find work on them. */
export function scanContent(lines: ScannedLine[], viewport: Viewport): TextContent {
  const items = lines.map((line): TextItem => {
    const cos = Math.cos(line.angle), sin = Math.sin(line.angle), width = line.width * viewport.width, height = line.height * viewport.height;
    const x = line.x * viewport.width - sin * height * BASELINE, y = line.y * viewport.height + cos * height * BASELINE;
    const [left, base] = viewport.convertToPdfPoint(x, y);
    const [right, rightBase] = viewport.convertToPdfPoint(x + cos * width, y + sin * width);
    const [up, upBase] = viewport.convertToPdfPoint(x + sin * height * LETTERS, y - cos * height * LETTERS);
    const length = Math.hypot(right - left, rightBase - base) || 1, size = Math.hypot(up - left, upBase - base);
    return { str: line.text, dir: 'ltr', transform: [(right - left) / length * size, (rightBase - base) / length * size, up - left, upBase - base, left, base], width: length, height: size, fontName: FONT, hasEOL: true };
  });
  return { items, styles: { [FONT]: { fontFamily: 'sans-serif', ascent: 0.9, descent: -0.2, vertical: false } }, lang: null };
}
