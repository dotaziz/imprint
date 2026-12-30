import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { InferenceSession, Tensor } from 'onnxruntime-node';
import sharp from 'sharp';
import type { ScannedLine } from '../shared/library.js';

type Runtime = { InferenceSession: { create(model: Uint8Array, options?: object): Promise<InferenceSession> }; Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => Tensor };
type Image = { data: Buffer; width: number; height: number };
/** A line of text at an angle: its centre, its half sizes along and across the line, and the line's direction. */
type Box = { x: number; y: number; along: number; across: number; angle: number };

// Detection and recognition settings published with PP-OCRv5; the detector's input is larger, for the small print of a full page.
const DETECT_LONG = 1088, STRIDE = 32;
const PIXEL = 0.3, BOX = 0.6, UNCLIP = 1.5, MIN_SIDE = 3;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
const LINE_HEIGHT = 48, MAX_LINE_WIDTH = 3200;
/** Below this the letters are mostly guesses: a picture, a stain, or a script the model does not know. */
const MIN_CONFIDENCE = 0.6;

/** transformers.js installs the runtime; it is resolved from there so both use the same one. */
const loadRuntime = () => {
  const require = createRequire(import.meta.url);
  return createRequire(require.resolve('@huggingface/transformers'))('onnxruntime-node') as Runtime;
};

/** The characters listed under character_dict in the model's settings file, one per line. */
export function readCharacters(yaml: string): string[] {
  const lines = yaml.split('\n'), start = lines.findIndex(line => line.trim() === 'character_dict:');
  if (start < 0) throw new Error('The text recognition model has no character list.');
  const characters: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const match = /^\s*- (.*)$/.exec(line);
    if (!match) break;
    const value = match[1];
    characters.push(/^'.*'$/.test(value) ? value.slice(1, -1).replaceAll("''", "'") : /^".*"$/.test(value) ? JSON.parse(value) as string : value);
  }
  return characters;
}

const median = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[values.length >> 1] : 0;

/** Connected areas of likely text in the detector's map, each as a tilted box in map pixels. */
export function textBoxes(map: Float32Array, width: number, height: number): Box[] {
  const seen = new Uint8Array(width * height), areas: number[][] = [];
  for (let start = 0; start < map.length; start++) {
    if (seen[start] || map[start] <= PIXEL) continue;
    const area = [start];
    seen[start] = 1;
    let sum = 0;
    for (let at = 0; at < area.length; at++) {
      const index = area[at], x = index % width;
      sum += map[index];
      for (const next of [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, index - width, index + width]) {
        if (next < 0 || next >= map.length || seen[next] || map[next] <= PIXEL) continue;
        seen[next] = 1;
        area.push(next);
      }
    }
    if (sum / area.length >= BOX) areas.push(area);
  }
  const shapes = areas.map(area => {
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const index of area) { const x = index % width, y = (index - x) / width; sx += x; sy += y; sxx += x * x; sxy += x * y; }
    const n = area.length, variance = sxx - sx * sx / n;
    return { area, slope: variance > 0 ? Math.atan((sxy - sx * sy / n) / variance) : 0 };
  });
  const measure = (area: number[], angle: number): Box => {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const index of area) {
      const x = index % width, y = (index - x) / width, u = x * cos + y * sin, v = y * cos - x * sin;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const u = (u0 + u1) / 2, v = (v0 + v1) / 2, along = (u1 - u0 + 1) / 2, across = (v1 - v0 + 1) / 2;
    const grow = 4 * along * across * UNCLIP / (4 * (along + across));
    return { x: u * cos - v * sin, y: u * sin + v * cos, along: along + grow, across: across + grow, angle };
  };
  // Short words tilt with the page; only long lines say by how much.
  const long = shapes.filter(shape => { const box = measure(shape.area, 0); return box.along > 5 * box.across; });
  const tilt = median(long.map(shape => shape.slope));
  return shapes.map(shape => measure(shape.area, long.includes(shape) ? shape.slope : tilt)).filter(box => Math.min(box.along, box.across) * 2 >= MIN_SIDE);
}

type Placed = { x: number; y: number; width: number; height: number };
const MIN_COLUMN_LINES = 3;

/** Lines in the order they are read: a page in columns is read column by column, with full-width headings in their place. */
export function readingOrder<T extends Placed>(lines: T[]): T[] {
  const columns = (part: T[]): [T[], T[]] | null => {
    const sorted = [...part].sort((a, b) => a.x - b.x);
    let right = -Infinity;
    for (const [index, line] of sorted.entries()) {
      if (index >= MIN_COLUMN_LINES && part.length - index >= MIN_COLUMN_LINES && line.x > right) return [sorted.slice(0, index), sorted.slice(index)];
      right = Math.max(right, line.x + line.width);
    }
    return null;
  };
  const byRow = (part: T[]) => {
    const rows: T[][] = [];
    for (const line of [...part].sort((a, b) => a.y + a.height / 2 - b.y - b.height / 2)) {
      const row = rows.at(-1), first = row?.[0];
      if (first && Math.abs(line.y + line.height / 2 - first.y - first.height / 2) < Math.min(line.height, first.height) / 2) row.push(line); else rows.push([line]);
    }
    return rows.flatMap(row => row.sort((a, b) => a.x - b.x));
  };
  const order = (part: T[]): T[] => {
    const split = columns(part);
    if (split) return [...order(split[0]), ...order(split[1])];
    const sorted = [...part].sort((a, b) => a.y - b.y);
    let bottom = -Infinity;
    for (const [index, line] of sorted.entries()) {
      if (index && line.y >= bottom) {
        const above = sorted.slice(0, index), below = sorted.slice(index);
        if (columns(above) || columns(below)) return [...order(above), ...order(below)];
      }
      bottom = Math.max(bottom, line.y + line.height);
    }
    return byRow(part);
  };
  return order(lines);
}

/** Reads the text in a picture of a page, on this computer. */
export class OcrEngine {
  private constructor(private readonly runtime: Runtime, private readonly detector: InferenceSession, private readonly reader: InferenceSession, private readonly characters: string[]) {}

  static async load(directory: string, threads: number): Promise<OcrEngine> {
    const runtime = loadRuntime(), options = { intraOpNumThreads: threads, interOpNumThreads: 1, logSeverityLevel: 3 };
    const [detector, reader, settings] = await Promise.all([
      readFile(join(directory, 'det.onnx')).then(model => runtime.InferenceSession.create(model, options)),
      readFile(join(directory, 'rec.onnx')).then(model => runtime.InferenceSession.create(model, options)),
      readFile(join(directory, 'rec.yml'), 'utf8'),
    ]);
    return new OcrEngine(runtime, detector, reader, [...readCharacters(settings), ' ']);
  }

  async read(picture: Uint8Array): Promise<ScannedLine[]> {
    const { data, info } = await sharp(picture).flatten({ background: '#fff' }).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const page: Image = { data, width: info.width, height: info.height };
    const lines: ScannedLine[] = [];
    for (const box of await this.detect(page)) {
      const read = await this.recognise(page, box);
      if (!read) continue;
      lines.push({
        text: read, x: (box.x - Math.cos(box.angle) * box.along + Math.sin(box.angle) * box.across) / page.width, y: (box.y - Math.sin(box.angle) * box.along - Math.cos(box.angle) * box.across) / page.height,
        width: 2 * box.along / page.width, height: 2 * box.across / page.height, angle: box.angle,
      });
    }
    return readingOrder(lines);
  }

  private async detect(page: Image): Promise<Box[]> {
    const scale = Math.min(1, DETECT_LONG / Math.max(page.width, page.height));
    const width = Math.max(STRIDE, Math.round(page.width * scale / STRIDE) * STRIDE), height = Math.max(STRIDE, Math.round(page.height * scale / STRIDE) * STRIDE);
    const small = await sharp(page.data, { raw: { width: page.width, height: page.height, channels: 3 } }).resize(width, height, { fit: 'fill' }).raw().toBuffer();
    const size = width * height, input = new Float32Array(3 * size);
    // The models were trained on blue-green-red pictures.
    for (let index = 0; index < size; index++) for (let channel = 0; channel < 3; channel++) input[channel * size + index] = (small[index * 3 + 2 - channel] / 255 - MEAN[channel]) / STD[channel];
    const output = await this.detector.run({ [this.detector.inputNames[0]]: new this.runtime.Tensor('float32', input, [1, 3, height, width]) });
    const sx = page.width / width, sy = page.height / height;
    return textBoxes(output[this.detector.outputNames[0]].data as Float32Array, width, height)
      .map(box => ({ x: box.x * sx, y: box.y * sy, along: box.along * sx, across: box.across * sy, angle: box.angle }));
  }

  private async recognise(page: Image, box: Box): Promise<string | null> {
    const width = Math.min(MAX_LINE_WIDTH, Math.max(16, Math.round(LINE_HEIGHT * box.along / box.across)));
    const size = width * LINE_HEIGHT, input = new Float32Array(3 * size), cos = Math.cos(box.angle), sin = Math.sin(box.angle);
    for (let row = 0; row < LINE_HEIGHT; row++) for (let column = 0; column < width; column++) {
      const u = ((column + 0.5) / width * 2 - 1) * box.along, v = ((row + 0.5) / LINE_HEIGHT * 2 - 1) * box.across;
      const x = Math.min(page.width - 1.001, Math.max(0, box.x + u * cos - v * sin)), y = Math.min(page.height - 1.001, Math.max(0, box.y + u * sin + v * cos));
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, at = (y0 * page.width + x0) * 3, below = at + page.width * 3;
      for (let channel = 0; channel < 3; channel++) {
        const from = 2 - channel;
        const top = page.data[at + from] * (1 - fx) + page.data[at + 3 + from] * fx, bottom = page.data[below + from] * (1 - fx) + page.data[below + 3 + from] * fx;
        input[channel * size + row * width + column] = (top * (1 - fy) + bottom * fy) / 127.5 - 1;
      }
    }
    const output = await this.reader.run({ [this.reader.inputNames[0]]: new this.runtime.Tensor('float32', input, [1, 3, LINE_HEIGHT, width]) });
    const result = output[this.reader.outputNames[0]], scores = result.data as Float32Array, [, steps, classes] = result.dims;
    let text = '', total = 0, kept = 0, previous = 0;
    for (let step = 0; step < steps; step++) {
      let best = 0;
      for (let index = 1; index < classes; index++) if (scores[step * classes + index] > scores[step * classes + best]) best = index;
      // 0 is "no letter"; a letter repeated without one between is the same letter seen twice.
      if (best && best !== previous) { text += this.characters[best - 1] ?? ''; total += scores[step * classes + best]; kept++; }
      previous = best;
    }
    return kept && total / kept >= MIN_CONFIDENCE && text.trim() ? text.trim() : null;
  }
}
