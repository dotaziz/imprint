import sharp from 'sharp';
import { PDFParse } from 'pdf-parse';
import type { Box } from './away-ai.js';

export interface InboundAttachment { filename?: string; mimeType: string; data: Buffer }
export interface Audio { mimeType: string; data: Buffer }
/** Local speech-to-text; the audio never leaves the computer. */
export type Transcribe = (audio: Audio) => Promise<string>;

export const MAX_PAGES = 8;
const MAX_SIDE = 2000;
const PDF_PAGES = 4;

export const jpegDataUrl = (data: Buffer) => `data:image/jpeg;base64,${data.toString('base64')}`;

/** Upright JPEG no larger than the graders need; null when the bytes are not an image. */
export async function normaliseImage(data: Buffer): Promise<Buffer | null> {
  try {
    return await sharp(data, { failOn: 'error' }).rotate().resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer();
  } catch { return null; }
}

async function pdfPages(data: Buffer): Promise<Buffer[]> {
  const parser = new PDFParse({ data: new Uint8Array(data) });
  try {
    const shots = await parser.getScreenshot({ first: PDF_PAGES, desiredWidth: 1600, imageBuffer: true, imageDataUrl: false });
    const pages = await Promise.all(shots.pages.map(page => normaliseImage(Buffer.from(page.data))));
    return pages.filter((page): page is Buffer => page !== null);
  } finally { await parser.destroy(); }
}

const isAudio = (a: InboundAttachment) => a.mimeType.startsWith('audio/') || /\.(ogg|opus|m4a|mp3|wav|aac|amr|webm)$/i.test(a.filename ?? '');
const isPdf = (a: InboundAttachment) => a.mimeType === 'application/pdf' || /\.pdf$/i.test(a.filename ?? '');

export interface ReadWork { pages: Buffer[]; transcripts: string[]; unreadable: number; voiceUnavailable: boolean; audio: Audio[] }

/** Photos, PDF pages and voice notes, ready to split and grade. Anything that cannot be opened is counted, never guessed at. */
export async function readAttachments(attachments: InboundAttachment[], transcribe: Transcribe | null): Promise<ReadWork> {
  const work: ReadWork = { pages: [], transcripts: [], unreadable: 0, voiceUnavailable: false, audio: [] };
  for (const attachment of attachments) {
    if (isAudio(attachment)) {
      const audio = { mimeType: attachment.mimeType, data: attachment.data };
      work.audio.push(audio);
      if (!transcribe) { work.voiceUnavailable = true; continue; }
      try {
        const transcript = (await transcribe(audio)).trim();
        if (transcript) work.transcripts.push(transcript); else work.unreadable++;
      } catch { work.voiceUnavailable = true; }
      continue;
    }
    if (isPdf(attachment)) {
      try { work.pages.push(...await pdfPages(attachment.data)); } catch { work.unreadable++; }
      continue;
    }
    if (!attachment.mimeType.startsWith('image/') && !/\.(jpe?g|png|webp|heic|heif|gif|tiff?)$/i.test(attachment.filename ?? '')) continue;
    const page = await normaliseImage(attachment.data);
    if (page) work.pages.push(page); else work.unreadable++;
  }
  work.pages = work.pages.slice(0, MAX_PAGES);
  return work;
}

const PAD = 0.03;
/** The answer's region with a little margin, so marks near its edge survive. */
export async function cropAnswer(page: Buffer, box: Box): Promise<{ image: Buffer; region: Box }> {
  const { width = 1, height = 1 } = await sharp(page).metadata();
  const x = Math.max(0, box.x - PAD), y = Math.max(0, box.y - PAD);
  const region = { x, y, w: Math.min(1, box.x + box.w + PAD) - x, h: Math.min(1, box.y + box.h + PAD) - y };
  const left = Math.floor(region.x * width), top = Math.floor(region.y * height);
  const image = await sharp(page).extract({ left, top, width: Math.max(1, Math.min(width - left, Math.ceil(region.w * width))), height: Math.max(1, Math.min(height - top, Math.ceil(region.h * height))) })
    .jpeg({ quality: 88 }).toBuffer();
  return { image, region };
}

/** Maps a box on a crop back onto the page it was cut from. */
export const onPage = (region: Box, box: Box): Box => ({ x: region.x + box.x * region.w, y: region.y + box.y * region.h, w: box.w * region.w, h: box.h * region.h });

/** The page with a numbered pin and outline at each error; the numbers match the feedback lines. */
export async function markUp(page: Buffer, pins: { number: number; box: Box }[]): Promise<Buffer> {
  const { width = 1, height = 1 } = await sharp(page).metadata();
  const radius = Math.max(14, Math.round(Math.min(width, height) * 0.022));
  const stroke = Math.max(3, Math.round(radius / 5));
  const shapes = pins.map(({ number, box }) => {
    const x = box.x * width, y = box.y * height, w = box.w * width, h = box.h * height;
    // Beside the box, so the pin never hides the work it points at.
    const cx = x - radius - stroke >= radius ? x - radius - stroke : Math.min(width - radius, x + w + radius + stroke), cy = Math.min(height - radius, Math.max(radius, y + radius));
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${stroke * 2}" fill="none" stroke="#d1453b" stroke-width="${stroke}"/>
      <circle cx="${cx}" cy="${cy}" r="${radius}" fill="#d1453b"/>
      <text x="${cx}" y="${cy}" dy="0.35em" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="${Math.round(radius * 1.2)}" fill="#ffffff">${number}</text>`;
  }).join('');
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes}</svg>`);
  return sharp(page).composite([{ input: overlay, top: 0, left: 0 }]).jpeg({ quality: 85 }).toBuffer();
}
