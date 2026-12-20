import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  buildFontsCss,
  buildGoogleFontsCssUrl,
  collectLocalFontFiles,
  getFontsStatus,
  mergeFontSpecs,
  parseGoogleFontsCss,
  syncFonts,
} from '../src/core/fonts.ts';
import { parseSvgDocument } from '../src/core/svg-layers.ts';

test('buildGoogleFontsCssUrl handles single 400, sorted multi-weights, and italic', () => {
  assert.equal(
    buildGoogleFontsCssUrl({ family: 'Dela Gothic One', weights: [400] }),
    'https://fonts.googleapis.com/css2?family=Dela+Gothic+One',
  );
  assert.equal(
    buildGoogleFontsCssUrl({ family: 'Noto Sans JP', weights: [900, 700, 700] }),
    'https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@700;900',
  );
  assert.equal(
    buildGoogleFontsCssUrl({ family: 'Cinzel', weights: [700, 400], italic: true }),
    'https://fonts.googleapis.com/css2?family=Cinzel:ital,wght@0,400;0,700;1,400;1,700',
  );
});

test('parseGoogleFontsCss extracts TTF/OTF @font-face declarations', () => {
  const css = `
@font-face {
  font-family: 'Noto Sans JP';
  font-style: normal;
  font-weight: 700;
  src: url(https://fonts.gstatic.com/s/notosansjp/v57/test-700.ttf) format('truetype');
}
@font-face {
  font-family: 'Noto Sans JP';
  font-style: italic;
  font-weight: 900;
  src: url(https://fonts.gstatic.com/s/notosansjp/v57/test-900-i.otf) format('opentype');
}
@font-face {
  font-family: 'Ignored Woff';
  font-style: normal;
  font-weight: 400;
  src: url(https://fonts.gstatic.com/s/ignored/test.woff2) format('woff2');
}
`;
  const faces = parseGoogleFontsCss(css);
  assert.equal(faces.length, 2);
  assert.deepEqual(faces[0], {
    family: 'Noto Sans JP',
    weight: 700,
    style: 'normal',
    url: 'https://fonts.gstatic.com/s/notosansjp/v57/test-700.ttf',
  });
  assert.deepEqual(faces[1], {
    family: 'Noto Sans JP',
    weight: 900,
    style: 'italic',
    url: 'https://fonts.gstatic.com/s/notosansjp/v57/test-900-i.otf',
  });
});

test('mergeFontSpecs merges duplicate families across sources', () => {
  const merged = mergeFontSpecs([
    { source: 'fonts.json', specs: [{ family: 'Noto Sans JP', weights: [700] }] },
    {
      source: 'designs/a/design.json',
      specs: [{ family: 'noto sans jp', weights: [900], italic: true }],
    },
  ]);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0], {
    family: 'Noto Sans JP',
    weights: [700, 900],
    italic: true,
    sources: ['designs/a/design.json', 'fonts.json'],
  });
});

test('buildFontsCss produces encoded @font-face rules for cached TTF/OTF files', () => {
  const css = buildFontsCss([
    {
      family: 'Dela Gothic One',
      weight: 400,
      style: 'normal',
      fileName: 'dela-gothic-one-400.ttf',
      sourceUrl: 'https://example.com/dela.ttf',
      provider: 'google-fonts',
      bytes: 1234,
      fetchedAt: '2026-12-20T00:00:00.000Z',
    },
  ]);
  assert.ok(css.includes("font-family: 'Dela Gothic One';"));
  assert.ok(css.includes('font-weight: 400;'));
  assert.ok(css.includes("/api/fonts/files/dela-gothic-one-400.ttf') format('truetype')"));
});

test('syncFonts downloads TTF via mock fetch, updates manifest, and skips cached on second run', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'agent-ink-fonts-'));
  let fetchCalls = 0;

  const mockFetch: typeof fetch = async (input) => {
    fetchCalls += 1;
    const url = String(input);
    if (url.startsWith('https://fonts.googleapis.com/css2?')) {
      const css = `
@font-face {
  font-family: 'Test Display';
  font-style: normal;
  font-weight: 400;
  src: url(https://fonts.gstatic.com/s/testdisplay/v1/test-400.ttf) format('truetype');
}`;
      return new Response(css, { status: 200, headers: { 'Content-Type': 'text/css' } });
    }
    if (url === 'https://fonts.gstatic.com/s/testdisplay/v1/test-400.ttf') {
      return new Response(Buffer.from([0x00, 0x01, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]), {
        status: 200,
        headers: { 'Content-Type': 'font/ttf' },
      });
    }
    return new Response('Not Found', { status: 404 });
  };

  try {
    const first = await syncFonts(tempDir, {
      specs: [{ family: 'Test Display', weights: [400] }],
      fetchImpl: mockFetch,
    });
    assert.equal(first.downloaded.length, 1);
    assert.equal(first.skipped, 0);
    assert.equal(first.totalCached, 1);
    assert.equal(fetchCalls, 2);

    const files = await collectLocalFontFiles(tempDir);
    assert.equal(files.length, 1);
    assert.equal(path.basename(files[0]), 'test-display-400.ttf');

    const second = await syncFonts(tempDir, {
      specs: [{ family: 'Test Display', weights: [400] }],
      fetchImpl: mockFetch,
    });
    assert.equal(second.downloaded.length, 0);
    assert.equal(second.skipped, 1);
    assert.equal(fetchCalls, 2, 'cached font should not refetch');

    const status = await getFontsStatus(tempDir);
    assert.equal(status.cached.length, 1);
    assert.equal(status.cached[0].family, 'Test Display');
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test('dai-shori-banner source.svg has 6 Inkscape layers and zero warnings', async () => {
  const svgText = await readFile(path.resolve('designs/dai-shori-banner/source.svg'), 'utf8');
  const inspect = parseSvgDocument(svgText);
  assert.deepEqual(inspect.viewBox, { x: 0, y: 0, width: 960, height: 540 });
  assert.equal(inspect.hasInkscapeNamespace, true);
  assert.equal(inspect.hasSodipodiNamespace, true);
  assert.equal(inspect.layers.length, 6);
  assert.deepEqual(inspect.warnings, []);
});
