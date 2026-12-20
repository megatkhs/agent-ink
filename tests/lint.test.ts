import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

const BIOME_BIN = path.resolve('node_modules/.bin/biome');
const FIXTURE_DIR = path.resolve('src/core');

interface LintRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runBiomeLintFixture(code: string): Promise<LintRunResult> {
  const unique = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const fixturePath = path.join(FIXTURE_DIR, `_lint-fixture-${unique}.ts`);
  await writeFile(fixturePath, code, 'utf8');

  try {
    return await new Promise<LintRunResult>((resolve) => {
      execFile(BIOME_BIN, ['lint', fixturePath], (error, stdout, stderr) => {
        const exitCode =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code ?? 1)
            : error
              ? 1
              : 0;
        resolve({ code: exitCode, stdout, stderr });
      });
    });
  } finally {
    await rm(fixturePath, { force: true });
  }
}

test('biome rejects relative import missing extension (useImportExtensions)', async () => {
  const res = await runBiomeLintFixture(
    "import { parseSvgDocument } from './svg-layers';\nexport const fn = parseSvgDocument;\n",
  );
  assert.notEqual(res.code, 0);
  assert.match(res.stdout + res.stderr, /useImportExtensions/);
});

test('biome rejects relative .js/.mjs imports at 1-level and 2-level depth (noRestrictedImports)', async () => {
  const oneLevel = await runBiomeLintFixture(
    "import { parseSvgDocument } from './svg-layers.js';\nexport const fn = parseSvgDocument;\n",
  );
  assert.notEqual(oneLevel.code, 0);
  assert.match(oneLevel.stdout + oneLevel.stderr, /noRestrictedImports/);

  const twoLevel = await runBiomeLintFixture(
    "import type { ViewBox } from '../../shared/types.js';\nexport type T = ViewBox;\n",
  );
  assert.notEqual(twoLevel.code, 0);
  assert.match(twoLevel.stdout + twoLevel.stderr, /noRestrictedImports/);
});

test('biome rejects type-only value import (useImportType)', async () => {
  const res = await runBiomeLintFixture(
    "import { ViewBox } from '../shared/types.ts';\nexport type T = ViewBox;\n",
  );
  assert.notEqual(res.code, 0);
  assert.match(res.stdout + res.stderr, /useImportType/);
});

test('biome rejects enum declaration (noEnum)', async () => {
  const res = await runBiomeLintFixture("export enum Mode {\n  A = 'a',\n}\n");
  assert.notEqual(res.code, 0);
  assert.match(res.stdout + res.stderr, /noEnum/);
});

test('biome rejects namespace declaration (noNamespace)', async () => {
  const res = await runBiomeLintFixture('export namespace Util {\n  export const x = 1;\n}\n');
  assert.notEqual(res.code, 0);
  assert.match(res.stdout + res.stderr, /noNamespace/);
});

test('biome rejects constructor parameter properties (noParameterProperties)', async () => {
  const res = await runBiomeLintFixture('export class Box {\n  constructor(public width: number) {}\n}\n');
  assert.notEqual(res.code, 0);
  assert.match(res.stdout + res.stderr, /noParameterProperties/);
});

test('biome rejects node builtin import without node: prefix (useNodejsImportProtocol)', async () => {
  const res = await runBiomeLintFixture("import path from 'path';\nexport const sep = path.sep;\n");
  assert.notEqual(res.code, 0);
  assert.match(res.stdout + res.stderr, /useNodejsImportProtocol/);
});

test('biome accepts compliant TypeScript code with .ts extension, import type, and node: protocol', async () => {
  const res = await runBiomeLintFixture(
    [
      "import path from 'node:path';",
      "import type { ViewBox } from '../shared/types.ts';",
      "import { parseSvgDocument } from './svg-layers.ts';",
      'export const helper = (vb: ViewBox): string => path.sep + String(vb.width) + typeof parseSvgDocument;',
      '',
    ].join('\n'),
  );
  assert.equal(res.code, 0, res.stdout + res.stderr);
});
