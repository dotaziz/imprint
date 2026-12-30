/** A box on one photo of the learner's page, in fractions of the photo's width and height (top-left origin). photo indexes the attempt's snapshotIds. */
export interface PageRegion { photo: number; x: number; y: number; width: number; height: number }

/** One error in an answer: one line saying what to fix, placed on the page or in the recording when it can be. */
export interface ErrorMark {
  line: string;
  region?: PageRegion;
  /** recording indexes the attempt's recordingIds; seconds from its start. */
  at?: { recording: number; seconds: number };
}

export interface TranscriptSegment { start: number; end: number; text: string }

/** A spoken answer. The audio stays on this computer; only the transcript goes to the tutor. */
export interface Recording {
  id: string; createdAt: string; durationMs: number; language: string;
  transcript: string; segments: TranscriptSegment[];
  /** What Imprint first wrote down, once the learner has corrected it. */
  original?: string;
}

export type VoiceModelState = 'absent' | 'downloading' | 'ready' | 'failed';
export interface VoiceModelStatus { model: string; state: VoiceModelState; error?: string; /** Bytes, while downloading. */ progress?: { received: number; total: number } }

/** What has been heard so far while recording. pending may still be rewritten; the saved transcript is made afresh from the whole recording. */
export interface LiveText { settled: string; pending: string }

export const MAX_TRANSCRIPT = 20_000;
export const MAX_RECORDING_BYTES = 24_000_000;

/** API contract
 * GET  /api/voice/model                      → VoiceModelStatus
 * POST /api/voice/model                      → VoiceModelStatus  (202; downloads the transcription model into local data)
 * POST   /api/voice/live                    → { id }  (409 until the model is downloaded)
 * POST   /api/voice/live/:id  (body: application/octet-stream, the next 16 kHz mono 16-bit samples) → LiveText
 * DELETE /api/voice/live/:id                → {}
 * POST /api/voice/recordings  (body: audio/wav, 16 kHz mono 16-bit PCM, ≤ MAX_RECORDING_BYTES) → Recording  (transcribed locally; empty transcript when nothing was heard)
 * GET  /api/voice/recordings/:id             → Recording
 * PATCH /api/voice/recordings/:id {transcript} → Recording  (the learner's correction; 409 once an answer with it is handed in)
 * GET  /api/voice/recordings/:id/audio       → audio/wav
 * POST /api/answers/watch {itemId, image}    → { hint: string | null }  (403 unless "watch while I work" is on; the frame is not stored)
 */
