/** Luminance of a small copy of a frame, one byte per pixel. */
export interface Gray { width: number; height: number; data: Uint8ClampedArray }

export async function grayOf(image: string, width = 320): Promise<Gray> {
  const element = new Image();
  element.src = image;
  await element.decode();
  const height = Math.max(1, Math.round(element.naturalHeight * width / element.naturalWidth));
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Could not read the camera picture.');
  context.drawImage(element, 0, 0, width, height);
  const rgba = context.getImageData(0, 0, width, height).data;
  const data = new Uint8ClampedArray(width * height);
  for (let i = 0; i < data.length; i++) data[i] = (rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000;
  return { width, height, data };
}

/** Spread of brightness: near zero for a blank or covered page. */
export function contrast({ data }: Gray) {
  let sum = 0, squares = 0;
  for (const value of data) { sum += value; squares += value * value; }
  const mean = sum / data.length;
  return Math.sqrt(Math.max(0, squares / data.length - mean * mean));
}

/** Variance of the Laplacian: high for crisp strokes, low for a blurred frame. */
export function sharpness({ width, height, data }: Gray) {
  let sum = 0, squares = 0, count = 0;
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    const value = 4 * data[i] - data[i - 1] - data[i + 1] - data[i - width] - data[i + width];
    sum += value; squares += value * value; count++;
  }
  if (!count) return 0;
  const mean = sum / count;
  return squares / count - mean * mean;
}

/** Mean absolute change between two frames of the same size; large while the page or pen moves. */
export function change(a: Gray, b: Gray) {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  let total = 0;
  for (let i = 0; i < a.data.length; i++) total += Math.abs(a.data[i] - b.data[i]);
  return total / a.data.length;
}

export const BLANK_CONTRAST = 8;
export const BLURRED = 12;

export type FrameProblem = 'blank' | 'blurred';
export function problemOf(gray: Gray): FrameProblem | null {
  if (contrast(gray) < BLANK_CONTRAST) return 'blank';
  if (sharpness(gray) < BLURRED) return 'blurred';
  return null;
}

/** Waiting for writing, then for the page to settle. Fires once per pause after movement. */
export class Stillness {
  private previous?: Gray;
  private moved = false;
  private stillSince = 0;
  constructor(private readonly threshold = 4, private readonly settleMs = 3000) {}

  push(gray: Gray, now: number): boolean {
    const delta = this.previous ? change(this.previous, gray) : 0;
    this.previous = gray;
    if (delta > this.threshold) { this.moved = true; this.stillSince = now; return false; }
    if (!this.moved || now - this.stillSince < this.settleMs) return false;
    this.moved = false;
    return true;
  }
}
