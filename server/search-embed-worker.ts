import { availableParallelism } from 'node:os';
import { parentPort, workerData } from 'node:worker_threads';
import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';

const { model, cacheDir } = workerData as { model: string; cacheDir: string };
env.cacheDir = cacheDir;
env.allowLocalModels = false;
// Indexing runs in the background: leave most cores to the learner's other work.
const threads = Number(process.env.IMPRINT_EMBED_THREADS) || Math.max(1, Math.floor(availableParallelism() / 4));
let extractor: Promise<FeatureExtractionPipeline> | undefined;

parentPort!.on('message', async ({ id, texts }: { id: number; texts: string[] }) => {
  try {
    extractor ??= pipeline('feature-extraction', model, { dtype: 'q8', session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 } });
    const output = await (await extractor)(texts, { pooling: 'cls', normalize: true });
    const data = new Float32Array(output.data as Float32Array);
    parentPort!.postMessage({ id, data, dimensions: output.dims.at(-1) }, [data.buffer]);
  } catch (error) {
    extractor = undefined;
    parentPort!.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
