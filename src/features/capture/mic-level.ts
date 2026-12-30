const SAMPLE_MS = 80;
const QUIETEST_DB = -60, LOUDEST_DB = -15;

/** Reports how loud the microphone is, from 0 to 1, and the seconds since it started. */
export function micLevel(stream: MediaStream, onLevel: (level: number, seconds: number) => void): () => void {
  const context = new AudioContext(), analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize), startedAt = performance.now();
  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
    const decibels = 20 * Math.log10(Math.max(rms, 1e-6));
    onLevel(Math.min(1, Math.max(0, (decibels - QUIETEST_DB) / (LOUDEST_DB - QUIETEST_DB))), (performance.now() - startedAt) / 1000);
  }, SAMPLE_MS);
  return () => { window.clearInterval(timer); void context.close(); };
}
