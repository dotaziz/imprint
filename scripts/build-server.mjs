import { build } from 'esbuild';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outdir = join(root, 'dist-server');
const packageSources = { 'imprint-plot': join(root, 'packages', 'plot', 'src'), 'imprint-plugin': join(root, 'packages', 'plugin-sdk', 'src') };

const inlinePackages = {
  name: 'inline-workspace-packages',
  setup(build) {
    build.onResolve({ filter: /^imprint-(plot|plugin)(\/.*)?$/ }, ({ path }) => {
      const name = path.split('/')[0];
      const entry = path === name ? 'index' : path.slice(name.length + 1);
      return { path: join(packageSources[name], `${entry}.ts`) };
    });
  },
};

await rm(outdir, { recursive: true, force: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: { index: 'server/index.ts', 'personalization-mcp-stdio': 'server/personalization-mcp-stdio.ts', 'search-embed-worker': 'server/search-embed-worker.ts', 'voice-worker': 'server/voice-worker.ts', 'ocr-worker': 'server/ocr-worker.ts', backup: 'scripts/backup.mjs' },
  outdir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['pdf-parse', 'pdfjs-dist', '@napi-rs/canvas', '@huggingface/transformers', 'sqlite-vec', 'sharp'],
  plugins: [inlinePackages],
  banner: { js: "import { createRequire as __imprintCreateRequire } from 'node:module'; const require = __imprintCreateRequire(import.meta.url);" },
  sourcemap: 'linked',
  legalComments: 'none',
  logLevel: 'warning',
  metafile: true,
});
const bytes = Object.entries(result.metafile.outputs).filter(([file]) => file.endsWith('.mjs')).reduce((sum, [, { bytes }]) => sum + bytes, 0);
console.log(`dist-server: ${(bytes / 1024).toFixed(0)} KB`);
