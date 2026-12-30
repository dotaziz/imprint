import { spawn } from 'node:child_process';

export const VOICE_SAMPLE_RATE = 16_000;
const MAX_DECODED_SECONDS = 600;

/** Any audio file (voice notes in Ogg, M4A, MP3…) as 16 kHz mono samples, decoded locally with ffmpeg. */
export function decodeAudio(data: Buffer): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-vn', '-ac', '1', '-ar', String(VOICE_SAMPLE_RATE), '-t', String(MAX_DECODED_SECONDS), '-f', 'f32le', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => ffmpeg.kill('SIGKILL'), 120_000);
    ffmpeg.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    ffmpeg.on('error', () => { clearTimeout(timer); reject(new VoiceError(503, 'Voice notes need ffmpeg to be installed.')); });
    ffmpeg.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new VoiceError(400, 'This audio could not be read.'));
      const pcm = Buffer.concat(chunks);
      const samples = new Float32Array(pcm.length >> 2);
      for (let i = 0; i < samples.length; i++) samples[i] = pcm.readFloatLE(i * 4);
      resolve(samples);
    });
    // ffmpeg may stop reading early on bad input; its exit code reports that.
    ffmpeg.stdin.on('error', () => undefined);
    ffmpeg.stdin.end(data);
  });
}

export class VoiceError extends Error { constructor(public status: number, message: string) { super(message); } }

/** 16-bit little-endian PCM as samples in [-1, 1]. */
export function readPcm(bytes: Buffer): Float32Array {
  const samples = new Float32Array(bytes.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2) / 32768;
  return samples;
}

/** Reads a 16 kHz mono 16-bit PCM WAV into samples in [-1, 1]. */
export function readWav(bytes: Buffer): { samples: Float32Array; durationMs: number } {
  const invalid = () => new VoiceError(400, 'The recording must be 16 kHz mono WAV audio.');
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw invalid();
  let offset = 12, format: { channels: number; rate: number; bits: number; pcm: boolean } | null = null;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4), size = bytes.readUInt32LE(offset + 4), body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= bytes.length) {
      format = { pcm: bytes.readUInt16LE(body) === 1, channels: bytes.readUInt16LE(body + 2), rate: bytes.readUInt32LE(body + 4), bits: bytes.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      if (!format?.pcm || format.channels !== 1 || format.rate !== VOICE_SAMPLE_RATE || format.bits !== 16) throw invalid();
      const end = Math.min(bytes.length, body + size);
      const samples = readPcm(bytes.subarray(body, end));
      return { samples, durationMs: Math.round(samples.length / VOICE_SAMPLE_RATE * 1000) };
    }
    offset = body + size + (size % 2);
  }
  throw invalid();
}
