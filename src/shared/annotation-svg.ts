import { classifyMarginRegions, PAPER_THEMES } from './proof-sheet.ts';
import {
  ANNOTATION_COLORS,
  type AnnotationItem,
  type AnnotationPayload,
  type ViewBox,
} from './types.ts';

export function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(1) : '0.0';
}

function fmtCoord(n: number): string {
  return Number.isFinite(n) ? String(Math.round(n * 10) / 10) : '0';
}

export function getViewBoxUnit(viewBox: ViewBox): number {
  const maxDim = Math.max(viewBox.width || 960, viewBox.height || 540);
  return Math.max(0.25, maxDim / 960);
}

export function strokePointsToSvgPath(points: Array<[number, number, number]>): string {
  if (points.length === 0) {
    return '';
  }
  const first = points[0];
  if (points.length === 1) {
    return `M ${fmt(first[0])} ${fmt(first[1])} L ${fmt(first[0] + 0.1)} ${fmt(first[1])}`;
  }
  if (points.length === 2) {
    const second = points[1];
    return `M ${fmt(first[0])} ${fmt(first[1])} L ${fmt(second[0])} ${fmt(second[1])}`;
  }

  let d = `M ${fmt(first[0])} ${fmt(first[1])}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const curr = points[i];
    const next = points[i + 1];
    const midX = (curr[0] + next[0]) / 2;
    const midY = (curr[1] + next[1]) / 2;
    d += ` Q ${fmt(curr[0])} ${fmt(curr[1])} ${fmt(midX)} ${fmt(midY)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${fmt(last[0])} ${fmt(last[1])}`;
  return d;
}

function renderNumberBadge(cx: number, cy: number, number: number, hex: string, unit: number): string {
  const r = 12 * unit;
  const fontSize = 12.5 * unit;
  return [
    `<circle cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(r)}" fill="${hex}" stroke="#ffffff" stroke-width="${fmt(2.2 * unit)}" />`,
    `<text x="${fmt(cx)}" y="${fmt(cy + fontSize * 0.36)}" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-weight="700" font-size="${fmt(fontSize)}" fill="#ffffff">${escapeXml(String(number))}</text>`,
  ].join('');
}

export function getStrokeRenderWidth(strokeWidth: number, penStyle: 'pen' | 'marker', unit: number): number {
  if (penStyle === 'marker') {
    return Math.max(8, (strokeWidth || 5) * 3.2) * unit;
  }
  return Math.max(1.5, strokeWidth || 4) * unit;
}

function renderAnnotationItem(item: AnnotationItem, unit: number): string {
  const colorMeta = ANNOTATION_COLORS[item.color] ?? ANNOTATION_COLORS.red;
  const hex = colorMeta.hex;
  const idAttr = escapeXml(item.id);

  if (item.kind === 'stroke') {
    const d = strokePointsToSvgPath(item.points);
    if (!d) {
      return '';
    }
    const penStyle = item.penStyle ?? 'pen';
    const width = getStrokeRenderWidth(item.strokeWidth, penStyle, unit);
    const parts = [`<g data-annotation-id="${idAttr}" data-kind="stroke" data-pen-style="${penStyle}">`];

    if (penStyle === 'marker') {
      parts.push(
        `<path d="${d}" fill="none" stroke="${hex}" stroke-opacity="0.34" stroke-width="${fmt(width)}" stroke-linecap="round" stroke-linejoin="round" />`,
      );
    } else {
      parts.push(
        `<path d="${d}" fill="none" stroke="${hex}" stroke-width="${fmt(width)}" stroke-linecap="round" stroke-linejoin="round" />`,
      );
    }

    if (item.showBadge) {
      const first = item.points[0];
      parts.push(renderNumberBadge(first[0] - 10 * unit, first[1] - 10 * unit, item.number, hex, unit));
    }

    parts.push('</g>');
    return parts.join('');
  }

  if (item.kind === 'box') {
    const { x, y, width, height } = item.bbox;
    const strokeWidth = 3 * unit;
    const dash = `${fmt(8 * unit)} ${fmt(5 * unit)}`;
    return [
      `<g data-annotation-id="${idAttr}" data-kind="box">`,
      `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(width)}" height="${fmt(height)}" rx="${fmt(4 * unit)}" fill="${hex}" fill-opacity="0.14" stroke="#ffffff" stroke-opacity="0.9" stroke-width="${fmt(strokeWidth + 2.4 * unit)}" />`,
      `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(width)}" height="${fmt(height)}" rx="${fmt(4 * unit)}" fill="none" stroke="${hex}" stroke-width="${fmt(strokeWidth)}" stroke-dasharray="${dash}" />`,
      renderNumberBadge(x, y, item.number, hex, unit),
      `</g>`,
    ].join('');
  }

  const pinRadius = 15 * unit;
  const fontSize = 14 * unit;
  return [
    `<g data-annotation-id="${idAttr}" data-kind="pin">`,
    `<circle cx="${fmt(item.x)}" cy="${fmt(item.y + 2 * unit)}" r="${fmt(pinRadius)}" fill="#000000" fill-opacity="0.32" />`,
    `<circle cx="${fmt(item.x)}" cy="${fmt(item.y)}" r="${fmt(pinRadius)}" fill="${hex}" stroke="#ffffff" stroke-width="${fmt(3 * unit)}" />`,
    `<text x="${fmt(item.x)}" y="${fmt(item.y + fontSize * 0.36)}" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-weight="700" font-size="${fmt(fontSize)}" fill="#ffffff">${escapeXml(String(item.number))}</text>`,
    `</g>`,
  ].join('');
}

export function buildAnnotationOverlayInner(annotations: AnnotationItem[], viewBox: ViewBox): string {
  if (annotations.length === 0) {
    return '';
  }
  const unit = getViewBoxUnit(viewBox);
  return annotations.map((item) => renderAnnotationItem(item, unit)).join('\n  ');
}

export function buildAnnotationOverlayGroup(annotations: AnnotationItem[], viewBox: ViewBox): string {
  const inner = buildAnnotationOverlayInner(annotations, viewBox);
  return `<g id="agent-ink-annotations-overlay" data-agent-ink="annotations">\n  ${inner}\n</g>`;
}

function kindLabel(item: AnnotationItem): string {
  switch (item.kind) {
    case 'stroke':
      return item.penStyle === 'marker' ? 'マーカー' : '手書きストローク';
    case 'box':
      return '枠囲み';
    case 'pin':
      return 'ピン';
  }
}

export function generateAnnotationMarkdown(
  payload: AnnotationPayload,
  artifacts: { pngPath: string; jsonPath: string; mdPath: string },
): string {
  const lines: string[] = [];
  const { viewBox } = payload;

  const marginRegionsSet = new Set<string>();
  const colorCounts = new Map<string, number>();
  const layerCounts = new Map<string, { label: string; count: number }>();

  for (const item of payload.annotations) {
    colorCounts.set(item.color, (colorCounts.get(item.color) ?? 0) + 1);
    for (const r of classifyMarginRegions(item.bbox, viewBox)) {
      marginRegionsSet.add(r);
    }
    for (const l of item.overlappingLayers) {
      const prev = layerCounts.get(l.id);
      layerCounts.set(l.id, { label: l.label, count: (prev?.count ?? 0) + 1 });
    }
  }

  lines.push(`# 赤入れレビュー: ${payload.designId}`);
  lines.push('');

  if (marginRegionsSet.size > 0) {
    lines.push(
      `> **余白に手書きコメントあり（${Array.from(marginRegionsSet).join('・')}）** — 校正紙 PNG（\`${artifacts.pngPath}\`）を目視して手書き文字・矢印の指示を確認してください。`,
    );
    lines.push('');
  }

  lines.push('## メタ情報');
  lines.push(`- 出力日時: \`${payload.exportedAt}\``);
  lines.push(`- 正本 SVG: \`${payload.sourcePath}\``);
  lines.push(`- 校正紙 / 合成 PNG: \`${artifacts.pngPath}\``);
  lines.push(`- 構造化 JSON: \`${artifacts.jsonPath}\``);
  lines.push(`- Markdown: \`${artifacts.mdPath}\``);
  lines.push(
    `- デザイン viewBox: \`${fmtCoord(viewBox.x)} ${fmtCoord(viewBox.y)} ${fmtCoord(viewBox.width)} ${fmtCoord(viewBox.height)}\``,
  );
  lines.push(`- 背景モード: \`${payload.background}\``);
  if (payload.paperTheme) {
    const paperMeta = PAPER_THEMES[payload.paperTheme];
    lines.push(`- 校正紙テーマ: ${paperMeta.label} (\`${payload.paperTheme}\`)`);
  }
  if (typeof payload.proofMargin === 'number') {
    lines.push(`- 校正紙余白: \`${payload.proofMargin}\` px`);
  }
  lines.push(`- 注釈件数: ${payload.annotations.length} 件`);
  lines.push('');

  if (payload.summaryNote.trim().length > 0) {
    lines.push('## 全体メモ');
    lines.push(payload.summaryNote.trim());
    lines.push('');
  }

  if (payload.annotations.length > 0) {
    lines.push('## 手書き赤入れサマリー');
    lines.push('| 色 | 意味 | 件数 |');
    lines.push('| --- | --- | ---: |');
    for (const [colorId, count] of colorCounts.entries()) {
      const meta = ANNOTATION_COLORS[colorId as keyof typeof ANNOTATION_COLORS] ?? ANNOTATION_COLORS.red;
      lines.push(`| ${meta.label} (\`${colorId}\`) | ${meta.meaning} | ${count} |`);
    }
    if (layerCounts.size > 0) {
      lines.push('');
      lines.push('### 重なりのあったレイヤー');
      for (const [id, info] of layerCounts.entries()) {
        lines.push(`- \`${id}\` (${info.label}): ${info.count} 件`);
      }
    }
    lines.push('');
  }

  lines.push('## レイヤー一覧');
  lines.push('| ID | ラベル | 表示 | 要素数 |');
  lines.push('| --- | --- | --- | ---: |');
  for (const layer of payload.layers) {
    const visibleOverride = payload.visibilityOverrides?.[layer.id];
    const isVisible = visibleOverride ?? layer.visible;
    const indent = layer.depth > 0 ? '└ '.repeat(layer.depth) : '';
    lines.push(
      `| \`${layer.id}\` | ${indent}${layer.label} | ${isVisible ? '表示' : '非表示'} | ${layer.elementCount} |`,
    );
  }
  lines.push('');

  lines.push('## 赤入れ一覧');
  if (payload.annotations.length === 0) {
    lines.push('赤入れ注釈はありません。');
  } else {
    const detailed = payload.annotations.filter(
      (item) => item.kind !== 'stroke' || item.note.trim().length > 0,
    );
    const plainStrokes = payload.annotations.filter(
      (item) => item.kind === 'stroke' && item.note.trim().length === 0,
    );

    for (const item of detailed) {
      const color = ANNOTATION_COLORS[item.color] ?? ANNOTATION_COLORS.red;
      const regions = classifyMarginRegions(item.bbox, viewBox);
      lines.push(`### #${item.number} [${color.label} / ${color.meaning}] ${kindLabel(item)}`);
      if (item.kind === 'pin') {
        lines.push(`- 座標 (viewBox): \`(${fmtCoord(item.x)}, ${fmtCoord(item.y)})\``);
      } else {
        const b = item.bbox;
        lines.push(
          `- 範囲 bbox (viewBox): \`x=${fmtCoord(b.x)}, y=${fmtCoord(b.y)}, w=${fmtCoord(b.width)}, h=${fmtCoord(b.height)}\``,
        );
      }
      if (regions.length > 0) {
        lines.push(`- 領域: ${regions.join('・')}`);
      }
      if (item.kind === 'stroke') {
        lines.push(`- ストローク点数: ${item.points.length} 点 (太さ ${item.strokeWidth})`);
      }
      const layerText =
        item.overlappingLayers.length > 0
          ? item.overlappingLayers.map((l) => `\`${l.id}\` (${l.label})`).join(', ')
          : 'なし';
      lines.push(`- 重なるレイヤー: ${layerText}`);
      const elemText =
        item.overlappingElements.length > 0
          ? item.overlappingElements.map((id) => `\`${id}\``).join(', ')
          : 'なし';
      lines.push(`- 重なる要素 ID: ${elemText}`);
      lines.push(`- メモ: ${item.note.trim().length > 0 ? item.note.trim() : '(未記入)'}`);
      lines.push('');
    }

    if (plainStrokes.length > 0) {
      lines.push('### 手書きストローク（メモなし・画像は校正紙 PNG を参照）');
      for (const item of plainStrokes) {
        const color = ANNOTATION_COLORS[item.color] ?? ANNOTATION_COLORS.red;
        const b = item.bbox;
        const regions = classifyMarginRegions(b, viewBox);
        const regionText = regions.length > 0 ? ` [${regions.join('・')}]` : '';
        const layerText =
          item.overlappingLayers.length > 0
            ? item.overlappingLayers.map((l) => `\`${l.id}\``).join(', ')
            : '余白のみ';
        lines.push(
          `- #${item.number} [${color.label}] ${kindLabel(item)}${regionText}: \`x=${fmtCoord(b.x)}, y=${fmtCoord(b.y)}, w=${fmtCoord(b.width)}, h=${fmtCoord(b.height)}\` / レイヤー: ${layerText}`,
        );
      }
      lines.push('');
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
