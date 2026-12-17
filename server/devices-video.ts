import { execFile } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PHONE_VIDEO_FRAMES } from '../shared/devices.js';

/** Local speech-to-text: 16 kHz mono samples in, the spoken words out. */
export type Transcribe = (audio: Float32Array) => Promise<string>;

export class VideoError extends Error {}

const SAMPLE_RATE = 16_000;
const MAX_SECONDS = 600;
/** Frames late in the clip are likelier to show the finished page. */
const FRAME_POINTS = [0.3, 0.65, 0.92].slice(0, PHONE_VIDEO_FRAMES);

function run(command: string, args: string[], maxBuffer = 16_000_000): Promise<Buffer> {
  return new Promise((resolve, reject) => execFile(command, args, { encoding: 'buffer', maxBuffer, timeout: 120_000 }, (error, stdout) => {
    if (error) reject(error); else resolve(stdout);
  }));
}

async function duration(file: string): Promise<number> {
  const out = (await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file])).toString().trim();
  const seconds = Number(out);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new VideoError('This video could not be read.');
  if (seconds > MAX_SECONDS) throw new VideoError('Send a video under 10 minutes.');
  return seconds;
}

async function frame(file: string, at: number, out: string): Promise<string> {
  await run('ffmpeg', ['-v', 'error', '-y', '-ss', at.toFixed(2), '-i', file, '-frames:v', '1',
    '-vf', "scale='if(gt(iw,ih),min(1600,iw),-2)':'if(gt(iw,ih),-2,min(1600,ih))'", '-q:v', '4', out]);
  return 'data:image/jpeg;base64,' + (await readFile(out)).toString('base64');
}

async function audio(file: string): Promise<Float32Array | null> {
  try {
    const pcm = await run('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', 'pipe:1'], SAMPLE_RATE * 4 * MAX_SECONDS + 1024);
    if (!pcm.length) return null;
    const samples = new Float32Array(pcm.length >> 2);
    for (let i = 0; i < samples.length; i++) samples[i] = pcm.readFloatLE(i * 4);
    return samples;
  } catch { return null; }
}

/** A video becomes a few still frames plus a local transcript of what was said; the video itself is not kept. */
export async function videoToAnswer(file: string, workDir: string, transcribe?: Transcribe): Promise<{ images: string[]; transcript?: string }> {
  try {
    const seconds = await duration(file);
    const images: string[] = [];
    for (const [index, point] of FRAME_POINTS.entries()) images.push(await frame(file, Math.min(seconds * point, Math.max(0, seconds - 0.1)), join(workDir, `frame-${index}.jpg`)));
    const samples = transcribe ? await audio(file) : null;
    const transcript = samples && samples.length > SAMPLE_RATE / 2 ? (await transcribe!(samples)).trim() : '';
    return { images, ...(transcript ? { transcript } : {}) };
  } catch (error) {
    if (error instanceof VideoError) throw error;
    throw new VideoError('This video could not be read.');
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
