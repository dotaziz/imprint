import { parentPort, workerData } from 'node:worker_threads';
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';

const { model, cacheDir } = workerData as { model: string; cacheDir: string };
env.cacheDir = cacheDir;
env.allowLocalModels = false;
let recognizer: Promise<AutomaticSpeechRecognitionPipeline> | undefined;

type Request = { id: number; type: 'load' } | { id: number; type: 'transcribe'; audio: Float32Array; language: string };
type Chunk = { timestamp: [number, number | null]; text: string };

parentPort!.on('message', async (request: Request) => {
  try {
    recognizer ??= pipeline('automatic-speech-recognition', model, { dtype: 'q8' }) as Promise<AutomaticSpeechRecognitionPipeline>;
    const asr = await recognizer;
    if (request.type === 'load') return parentPort!.postMessage({ id: request.id });
    const output = await asr(request.audio, { return_timestamps: true, chunk_length_s: 30, stride_length_s: 5, language: request.language, task: 'transcribe' });
    const result = Array.isArray(output) ? output[0] : output;
    const chunks = ((result as { chunks?: Chunk[] }).chunks ?? []).map(chunk => ({ start: chunk.timestamp[0], end: chunk.timestamp[1], text: chunk.text }));
    parentPort!.postMessage({ id: request.id, text: result.text, chunks });
  } catch (error) {
    recognizer = undefined;
    parentPort!.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
});
