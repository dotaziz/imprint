import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { retrievalFromEnv } from '../server/retrieval-service.js';

test('the retrieval service is only used where its Python project is', t => {
  const folder = mkdtempSync(join(tmpdir(), 'imprint-retrieval-'));
  const before = { path: process.env.IMPRINT_RETRIEVAL_PATH, mode: process.env.IMPRINT_RETRIEVAL };
  t.after(() => {
    rmSync(folder, { recursive: true });
    for (const [name, value] of [['IMPRINT_RETRIEVAL_PATH', before.path], ['IMPRINT_RETRIEVAL', before.mode]] as const)
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
  });
  delete process.env.IMPRINT_RETRIEVAL;
  process.env.IMPRINT_RETRIEVAL_PATH = folder;
  const lines: string[] = [];
  assert.equal(retrievalFromEnv(folder, line => lines.push(line)), undefined);
  assert.match(lines[0], /no project at/);
  writeFileSync(join(folder, 'pyproject.toml'), '');
  assert.ok(retrievalFromEnv(folder));
  process.env.IMPRINT_RETRIEVAL = 'off';
  assert.equal(retrievalFromEnv(folder), undefined);
});
