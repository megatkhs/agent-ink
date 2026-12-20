import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { exportOptimizedSvg, exportOptimizedSvgFile } from '../src/core/export.ts';
import { renderSvgToPng } from '../src/core/render.ts';
import { applyLayerVisibility, composeAnnotatedSvg, parseSvgDocument } from '../src/core/svg-layers.ts';
import { generateAnnotationMarkdown } from '../src/shared/annotation-svg.ts';
import type { AnnotationItem, AnnotationPayload } from '../src/shared/types.ts';

const SAMPLE_SVG_PATH = path.resolve('designs/level-up-badge/source.svg');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function createSampleAnnotations(): AnnotationItem[] {
  return [
    {
      id: 'ann-1',
      number: 1,
      kind: 'stroke',
      color: 'red',
      strokeWidth: 5,
      points: [
        [280, 210, 0.6],
        [360, 195, 0.8],
        [440, 220, 0.7],
      ],
      bbox: { x: 270, y: 185, width: 180, height: 45 },
      note: '文字のハイライトをもう少し強くしたい',
      createdAt: '2026-12-20T12:00:00.000Z',
      overlappingLayers: [{ id: 'layer-typography', label: '05 Title Typography' }],
      overlappingElements: ['title-fill'],
    },
    {
      id: 'ann-2',
      number: 2,
      kind: 'box',
      color: 'amber',
      bbox: { x: 390, y: 40, width: 180, height: 90 },
      note: '王冠をやや大きめにしてバランス調整',
      createdAt: '2026-12-20T12:01:00.000Z',
      overlappingLayers: [{ id: 'layer-emblem', label: '04 Crown & Stars' }],
      overlappingElements: ['crown-silhouette', 'crown-gem-center'],
    },
    {
      id: 'ann-3',
      number: 3,
      kind: 'pin',
      color: 'blue',
      x: 480,
      y: 380,
      bbox: { x: 466, y: 366, width: 28, height: 28 },
      note: 'リボンの文言はこのままで OK か確認',
      createdAt: '2026-12-20T12:02:00.000Z',
      overlappingLayers: [
        { id: 'layer-typography', label: '05 Title Typography' },
        { id: 'layer-ribbon', label: '03 Ribbon & Banner' },
      ],
      overlappingElements: ['subtitle-fill', 'ribbon-body'],
    },
  ];
}

test('parseSvgDocument extracts viewBox, namespaces, and 6 Inkscape layers without warnings', async () => {
  const svgText = await readFile(SAMPLE_SVG_PATH, 'utf8');
  const inspect = parseSvgDocument(svgText);

  assert.deepEqual(inspect.viewBox, { x: 0, y: 0, width: 960, height: 540 });
  assert.equal(inspect.width, 960);
  assert.equal(inspect.height, 540);
  assert.equal(inspect.hasInkscapeNamespace, true);
  assert.equal(inspect.hasSodipodiNamespace, true);
  assert.equal(inspect.layers.length, 6);
  assert.deepEqual(
    inspect.layers.map((l) => l.id),
    [
      'layer-backdrop',
      'layer-frame',
      'layer-ribbon',
      'layer-emblem',
      'layer-typography',
      'layer-sparkles',
    ],
  );
  assert.deepEqual(inspect.warnings, []);
});

test('applyLayerVisibility hides target layer without removing inkscape attributes', async () => {
  const svgText = await readFile(SAMPLE_SVG_PATH, 'utf8');
  const modified = applyLayerVisibility(svgText, {
    'layer-sparkles': false,
    'layer-ribbon': true,
  });

  const parsed = parseSvgDocument(modified);
  assert.equal(parsed.hasInkscapeNamespace, true);
  const sparkles = parsed.layers.find((l) => l.id === 'layer-sparkles');
  const ribbon = parsed.layers.find((l) => l.id === 'layer-ribbon');
  const typography = parsed.layers.find((l) => l.id === 'layer-typography');

  assert.equal(sparkles?.visible, false);
  assert.equal(ribbon?.visible, true);
  assert.equal(typography?.visible, true);
  assert.ok(modified.includes('inkscape:label="06 Sparkles &amp; Shine"'));
});

test('composeAnnotatedSvg and generateAnnotationMarkdown include stroke, box, and pin', async () => {
  const svgText = await readFile(SAMPLE_SVG_PATH, 'utf8');
  const inspect = parseSvgDocument(svgText);
  const annotations = createSampleAnnotations();

  const composed = composeAnnotatedSvg(svgText, annotations, inspect.viewBox);
  assert.ok(composed.includes('id="agent-ink-annotations-overlay"'));
  assert.ok(composed.includes('data-kind="stroke"'));
  assert.ok(composed.includes('data-kind="box"'));
  assert.ok(composed.includes('data-kind="pin"'));

  const payload: AnnotationPayload = {
    schemaVersion: 1,
    designId: 'level-up-badge',
    sourcePath: 'designs/level-up-badge/source.svg',
    exportedAt: '2026-12-20T12:03:00.000Z',
    background: 'dark',
    viewBox: inspect.viewBox,
    layers: inspect.layers,
    annotations,
    summaryNote: '全体の豪華さを維持しつつ王冠とタイトルを調整',
  };

  const md = generateAnnotationMarkdown(payload, {
    pngPath: 'annotations/level-up-badge/latest.png',
    jsonPath: 'annotations/level-up-badge/latest.json',
    mdPath: 'annotations/level-up-badge/latest.md',
  });

  assert.ok(md.includes('# 赤入れレビュー: level-up-badge'));
  assert.ok(md.includes('手書きストローク'));
  assert.ok(md.includes('枠囲み'));
  assert.ok(md.includes('ピン'));
  assert.ok(md.includes('`layer-typography`'));
  assert.ok(md.includes('`crown-silhouette`'));
  assert.ok(md.includes('全体の豪華さを維持しつつ王冠とタイトルを調整'));
});

test('renderSvgToPng renders valid PNGs for source and annotated SVG via resvg', async () => {
  const svgText = await readFile(SAMPLE_SVG_PATH, 'utf8');
  const inspect = parseSvgDocument(svgText);

  const basePng = await renderSvgToPng(svgText, { background: 'dark' });
  assert.deepEqual(basePng.subarray(0, 8), PNG_SIGNATURE);
  assert.ok(basePng.byteLength > 10_000, `PNG seems too small: ${basePng.byteLength}`);

  const composed = composeAnnotatedSvg(svgText, createSampleAnnotations(), inspect.viewBox);
  const annotatedPng = await renderSvgToPng(composed, { background: 'dark' });
  assert.deepEqual(annotatedPng.subarray(0, 8), PNG_SIGNATURE);
  assert.ok(annotatedPng.byteLength > 10_000);
});

test('exportOptimizedSvg shrinks output, keeps viewBox, and refuses overwriting source', async () => {
  const svgText = await readFile(SAMPLE_SVG_PATH, 'utf8');
  const optimized = exportOptimizedSvg(svgText, { precision: 2 });

  assert.ok(optimized.includes('viewBox="0 0 960 540"'));
  assert.ok(!optimized.includes('inkscape:groupmode'));
  assert.ok(optimized.length < svgText.length);

  await assert.rejects(
    () => exportOptimizedSvgFile(SAMPLE_SVG_PATH, SAMPLE_SVG_PATH),
    /正本 SVG を直接上書きすることはできません/,
  );

  const tempDir = await mkdtemp(path.join(tmpdir(), 'agent-ink-export-'));
  try {
    const outFile = path.join(tempDir, 'out.svg');
    const stats = await exportOptimizedSvgFile(SAMPLE_SVG_PATH, outFile);
    assert.ok(stats.outputBytes < stats.inputBytes);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
