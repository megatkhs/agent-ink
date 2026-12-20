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

function renderAnnotationItem(item: AnnotationItem, unit: number): string {
  const colorMeta = ANNOTATION_COLORS[item.color] ?? ANNOTATION_COLORS.red;
  const hex = colorMeta.hex;
  const idAttr = escapeXml(item.id);

  if (item.kind === 'stroke') {
    const d = strokePointsToSvgPath(item.points);
    if (!d) {
      return '';
    }
    const baseWidth = Math.max(1.5, item.strokeWidth || 4) * unit;
    const first = item.points[0];
    const badgeX = first[0] - 10 * unit;
    const badgeY = first[1] - 10 * unit;
    return [
      `<g data-annotation-id="${idAttr}" data-kind="stroke">`,
      `<path d="${d}" fill="none" stroke="#ffffff" stroke-opacity="0.92" stroke-width="${fmt(baseWidth + 3.2 * unit)}" stroke-linecap="round" stroke-linejoin="round" />`,
      `<path d="${d}" fill="none" stroke="${hex}" stroke-width="${fmt(baseWidth)}" stroke-linecap="round" stroke-linejoin="round" />`,
      renderNumberBadge(badgeX, badgeY, item.number, hex, unit),
      `</g>`,
    ].join('');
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

function kindLabel(kind: AnnotationItem['kind']): string {
  switch (kind) {
    case 'stroke':
      return '手書きストローク';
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

  lines.push(`# 赤入れレビュー: ${payload.designId}`);
  lines.push('');
  lines.push('## メタ情報');
  lines.push(`- 出力日時: \`${payload.exportedAt}\``);
  lines.push(`- 正本 SVG: \`${payload.sourcePath}\``);
  lines.push(`- 合成 PNG: \`${artifacts.pngPath}\``);
  lines.push(`- 構造化 JSON: \`${artifacts.jsonPath}\``);
  lines.push(`- Markdown: \`${artifacts.mdPath}\``);
  lines.push(
    `- viewBox: \`${fmtCoord(viewBox.x)} ${fmtCoord(viewBox.y)} ${fmtCoord(viewBox.width)} ${fmtCoord(viewBox.height)}\``,
  );
  lines.push(`- 背景モード: \`${payload.background}\``);
  lines.push(`- 注釈件数: ${payload.annotations.length} 件`);
  lines.push('');

  if (payload.summaryNote.trim().length > 0) {
    lines.push('## 全体メモ');
    lines.push(payload.summaryNote.trim());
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
    for (const item of payload.annotations) {
      const color = ANNOTATION_COLORS[item.color] ?? ANNOTATION_COLORS.red;
      lines.push(`### #${item.number} [${color.label} / ${color.meaning}] ${kindLabel(item.kind)}`);
      if (item.kind === 'pin') {
        lines.push(`- 座標 (viewBox): \`(${fmtCoord(item.x)}, ${fmtCoord(item.y)})\``);
      } else {
        const b = item.bbox;
        lines.push(
          `- 範囲 bbox (viewBox): \`x=${fmtCoord(b.x)}, y=${fmtCoord(b.y)}, w=${fmtCoord(b.width)}, h=${fmtCoord(b.height)}\``,
        );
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
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
