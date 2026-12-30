import { randomUUID } from 'node:crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { MAX_RECORDING_BYTES, MAX_TRANSCRIPT, type Recording } from '../shared/answers.js';
import { RouteError, statusOf, uuidPattern } from './library-routes.js';
import type { Transcriber } from './voice-transcriber.js';
import { corrected } from './voice-correction.js';
import type { VoiceStore } from './voice-store.js';
import { decodeAudio, readPcm, readWav, VoiceError } from './voice-wav.js';

export interface VoiceService {
  /** Transcribes and saves a 16 kHz mono WAV recording. */
  record(wav: Buffer): Promise<Recording>;
  /** The words in 16 kHz mono samples, without saving them (phone videos). */
  fromSamples(samples: Float32Array): Promise<string>;
  /** The words in any audio file, without saving it (email and WhatsApp voice notes). */
  fromAudio(audio: { mimeType: string; data: Buffer }): Promise<string>;
}

export function createVoiceService(store: VoiceStore, transcriber: Transcriber, language: () => Promise<string>): VoiceService {
  const words = async (samples: Float32Array) => {
    try { return await transcriber.transcribe(samples, await language()); }
    catch { throw new VoiceError(503, 'Voice transcription is not available right now. Try again, or check the voice model in Settings.'); }
  };
  const transcript = async (wav: Buffer) => {
    const { samples, durationMs } = readWav(wav);
    if (!durationMs) throw new VoiceError(400, 'The recording is empty.');
    return { durationMs, ...await words(samples) };
  };
  return {
    async record(wav) {
      const heard = await transcript(wav);
      if (!heard.text.trim()) throw new VoiceError(422, "Couldn't hear that. Try again a little closer to the microphone.");
      const recording: Recording = { id: randomUUID(), createdAt: new Date().toISOString(), durationMs: heard.durationMs, language: await language(), transcript: heard.text, segments: heard.segments };
      store.put(recording, wav, 'audio/wav');
      return recording;
    },
    async fromSamples(samples) { return (await words(samples)).text; },
    async fromAudio(audio) { return (await words(await decodeAudio(audio.data))).text; },
  };
}

const correctionSchema = z.object({ transcript: z.string().trim().min(1).max(MAX_TRANSCRIPT) }).strict();

/** Mounted under /api/voice. handedIn: whether an answer already uses the recording, which fixes its words. */
export function voiceRoutes(service: VoiceService, store: VoiceStore, transcriber: Transcriber, language: () => Promise<string>, handedIn: (recordingId: string) => boolean = () => false) {
  const router = Router();
  const live = async <T>(work: Promise<T>) => {
    try { return await work; }
    catch (error) { throw new RouteError(503, error instanceof Error ? error.message : 'Live words are not available right now.'); }
  };
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.param('id', (_req, _res, next, id: string) => next(uuidPattern.test(id) ? undefined : new RouteError(400, 'Invalid recording ID.')));
  router.get('/model', (_req, res) => res.json(transcriber.status()));
  router.post('/model', (_req, res) => { transcriber.download(); res.status(202).json(transcriber.status()); });
  router.post('/live', async (_req, res) => {
    // Live words are an extra: they never start the model download by themselves.
    if (transcriber.status().state !== 'ready') throw new RouteError(409, 'The voice model is not downloaded yet.');
    res.status(201).json({ id: await live(transcriber.startLive(await language())) });
  });
  router.post('/live/:id', express.raw({ type: 'application/octet-stream', limit: MAX_RECORDING_BYTES }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new RouteError(415, 'Send the audio as 16-bit samples.');
    res.json(await live(transcriber.pushLive(req.params.id, readPcm(req.body))));
  });
  router.delete('/live/:id', async (req, res) => {
    await live(transcriber.endLive(req.params.id));
    res.json({});
  });
  router.post('/recordings', express.raw({ type: 'audio/wav', limit: MAX_RECORDING_BYTES }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new RouteError(415, 'Send the recording as WAV audio.');
    res.json(await service.record(req.body));
  });
  router.get('/recordings/:id', (req, res) => {
    const recording = store.get(req.params.id);
    if (!recording) throw new RouteError(404, 'Recording not found.');
    res.json(recording);
  });
  router.patch('/recordings/:id', (req, res) => {
    const request = correctionSchema.safeParse(req.body);
    if (!request.success) throw new RouteError(400, 'Write what you said, or remove the recording.');
    const recording = store.get(req.params.id);
    if (!recording) throw new RouteError(404, 'Recording not found.');
    if (handedIn(recording.id)) throw new RouteError(409, 'This answer is already handed in, so its words can no longer change.');
    const next = corrected(recording, request.data.transcript);
    if (next !== recording) store.update(next);
    res.json(next);
  });
  router.get('/recordings/:id/audio', (req, res) => {
    const audio = store.audio(req.params.id);
    if (!audio) throw new RouteError(404, 'Recording not found.');
    const size = audio.data.length;
    res.type(audio.mimeType).set('Accept-Ranges', 'bytes').set('Cache-Control', 'private, no-store');
    const ranges = req.range(size);
    if (ranges === -1) return res.status(416).set('Content-Range', `bytes */${size}`).end();
    if (!Array.isArray(ranges) || ranges.type !== 'bytes' || ranges.length !== 1) return res.send(audio.data);
    const { start, end } = ranges[0];
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`).send(audio.data.subarray(start, end + 1));
  });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    const status = statusOf(error) ?? ((error as { type?: string })?.type === 'entity.too.large' ? 413 : null);
    if (status === 413) return res.status(413).json({ error: 'The recording is too long. Keep it under ten minutes.' });
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
