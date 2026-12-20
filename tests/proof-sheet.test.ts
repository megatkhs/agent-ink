import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { collectLocalFontFiles } from '../src/core/fonts.ts';
import { renderSvgToPng } from '../src/core/render.ts';
import { composeProofSheetSvg, parseSvgDocument } from '../src/core/svg-layers.ts';
import { buildAnnotationOverlayInner, generateAnnotationMarkdown } from '../src/shared/annotation-svg.ts';
import {
  classifyMarginRegions,
  computeProofSheetLayout,
  doesEraserSegmentHitPoints,
} from '../src/shared/proof-sheet.ts';
import type { AnnotationItem, AnnotationPayload } from '../src/shared/types.ts';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('computeProofSheetLayout computes margin and expanded sheet viewBox', () => {
  const vb = { x: 0, y: 0, width: 960, height: 540 };
  const layout = computeProofSheetLayout(vb);
  assert.equal(layout.margin, Math.round(960 * 0.22));
  assert.deepEqual(layout.sheetViewBox, {
    x: -layout.margin,
    y: -layout.margin,
    width: 960 + layout.margin * 2,
    height: 540 + layout.margin * 2,
  });

  const custom = computeProofSheetLayout({ x: 10, y: 20, width: 500, height: 300 }, 100);
  assert.equal(custom.margin, 100);
  assert.deepEqual(custom.sheetViewBox, { x: -90, y: -80, width: 700, height: 500 });
});

test('doesEraserSegmentHitPoints handles crossing, near, single-point, and miss cases', () => {
  const line: Array<[number, number, number]> = [
    [100, 100, 0.5],
    [200, 100, 0.5],
  ];
  assert.equal(doesEraserSegmentHitPoints(150, 80, 150, 120, line, 6), true);
  assert.equal(doesEraserSegmentHitPoints(150, 108, 160, 108, line, 10), true);
  assert.equal(doesEraserSegmentHitPoints(150, 140, 160, 140, line, 10), false);
  assert.equal(doesEraserSegmentHitPoints(100, 100, 105, 105, [[102, 102, 0.5]], 5), true);
  assert.equal(doesEraserSegmentHitPoints(0, 0, 10, 10, [[102, 102, 0.5]], 5), false);
});

test('classifyMarginRegions identifies top, bottom, left, and right margin overlaps', () => {
  const vb = { x: 0, y: 0, width: 960, height: 540 };
  assert.deepEqual(classifyMarginRegions({ x: 100, y: 100, width: 50, height: 50 }, vb), []);
  assert.deepEqual(classifyMarginRegions({ x: -120, y: -40, width: 80, height: 80 }, vb), ['上余白', '左余白']);
  assert.deepEqual(classifyMarginRegions({ x: 920, y: 500, width: 140, height: 90 }, vb), ['下余白', '右余白']);
});

test('stroke overlay omits badge by default and uses semi-transparent width for marker', () => {
  const vb = { x: 0, y: 0, width: 960, height: 540 };
  const items: AnnotationItem[] = [
    {
      id: 's-pen',
      number: 1,
      kind: 'stroke',
      penStyle: 'pen',
      showBadge: false,
      color: 'red',
      strokeWidth: 4,
      points: [
        [100, 100, 0.6],
        [200, 120, 0.7],
      ],
      bbox: { x: 96, y: 96, width: 108, height: 28 },
      note: '',
      createdAt: '2026-12-20T12:00:00.000Z',
      overlappingLayers: [],
      overlappingElements: [],
    },
    {
      id: 's-marker',
      number: 2,
      kind: 'stroke',
      penStyle: 'marker',
      color: 'amber',
      strokeWidth: 4,
      points: [
        [300, 200, 0.6],
        [450, 200, 0.6],
      ],
      bbox: { x: 292, y: 192, width: 166, height: 16 },
      note: '',
      createdAt: '2026-12-20T12:00:01.000Z',
      overlappingLayers: [],
      overlappingElements: [],
    },
  ];
  const inner = buildAnnotationOverlayInner(items, vb);
  assert.ok(!inner.includes('<circle '), 'freehand strokes should not render badge circles by default');
  assert.ok(inner.includes('stroke-opacity="0.34"'), 'marker should be semi-transparent');
});

test('composeProofSheetSvg renders expanded PNG with margin strokes and Markdown notice', async () => {
  const svgPath = path.resolve('designs/dai-shori-banner/source.svg');
  const svgText = await readFile(svgPath, 'utf8');
  const inspect = parseSvgDocument(svgText);
  const layout = computeProofSheetLayout(inspect.viewBox);

  const annotations: AnnotationItem[] = [
    {
      id: 'proof-1',
      number: 1,
      kind: 'stroke',
      penStyle: 'pen',
      color: 'red',
      strokeWidth: 4,
      points: [
        [480, 150, 0.6],
        [620, 120, 0.7],
        [820, 60, 0.7],
        [1020, 20, 0.7],
      ],
      bbox: { x: 476, y: 16, width: 548, height: 138 },
      note: '',
      createdAt: '2026-12-20T12:00:00.000Z',
      overlappingLayers: [{ id: 'layer-typography', label: '05 Japanese Title' }],
      overlappingElements: ['ds-title-fill'],
    },
    {
      id: 'proof-2',
      number: 2,
      kind: 'stroke',
      penStyle: 'marker',
      color: 'amber',
      strokeWidth: 4,
      points: [
        [240, 398, 0.6],
        [720, 398, 0.6],
      ],
      bbox: { x: 232, y: 390, width: 496, height: 16 },
      note: '',
      createdAt: '2026-12-20T12:01:00.000Z',
      overlappingLayers: [{ id: 'layer-typography', label: '05 Japanese Title' }],
      overlappingElements: ['ds-subtitle-fill'],
    },
  ];

  const proofSvg = composeProofSheetSvg(svgText, annotations, inspect.viewBox, {
    designId: 'dai-shori-banner',
    background: 'dark',
    paperTheme: 'white',
    proofMargin: layout.margin,
  });

  assert.ok(proofSvg.includes('id="agent-ink-proof-paper"'));
  assert.ok(proofSvg.includes('id="agent-ink-proof-crop-marks"'));
  assert.ok(proofSvg.includes(`width="${layout.sheetViewBox.width}"`));

  const fontFiles = await collectLocalFontFiles(path.resolve('.'));
  const png = await renderSvgToPng(proofSvg, { engine: 'resvg', fontFiles });
  assert.deepEqual(png.subarray(0, 8), PNG_SIGNATURE);
  assert.ok(png.byteLength > 20_000);

  const payload: AnnotationPayload = {
    schemaVersion: 1,
    designId: 'dai-shori-banner',
    sourcePath: 'designs/dai-shori-banner/source.svg',
    exportedAt: '2026-12-20T12:02:00.000Z',
    background: 'dark',
    paperTheme: 'white',
    proofMargin: layout.margin,
    viewBox: inspect.viewBox,
    layers: inspect.layers,
    annotations,
    summaryNote: '',
  };

  const md = generateAnnotationMarkdown(payload, {
    pngPath: 'annotations/dai-shori-banner/latest.png',
    jsonPath: 'annotations/dai-shori-banner/latest.json',
    mdPath: 'annotations/dai-shori-banner/latest.md',
  });
  assert.ok(md.includes('余白に手書きコメントあり'));
  assert.ok(md.includes('右余白'));
  assert.ok(md.includes('手書き赤入れサマリー'));
  assert.ok(md.includes('校正紙テーマ: 白紙'));
});
