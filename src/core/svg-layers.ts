import { XMLParser } from 'fast-xml-parser';
import { buildAnnotationOverlayGroup, escapeXml } from '../shared/annotation-svg.ts';
import { computeProofSheetLayout, PAPER_THEMES } from '../shared/proof-sheet.ts';
import type {
  AnnotationItem,
  BackgroundMode,
  LayerInfo,
  PaperTheme,
  SvgInspectResult,
  ViewBox,
} from '../shared/types.ts';

type OrderedNode = Record<string, unknown> & {
  ':@'?: Record<string, string | number | boolean>;
};

const DRAWABLE_TAGS = new Set([
  'path',
  'rect',
  'circle',
  'ellipse',
  'polygon',
  'polyline',
  'line',
  'text',
  'image',
  'use',
]);

const xmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  trimValues: false,
});

function parseNumericLength(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const match = value.trim().match(/^(-?\d+(?:\.\d+)?)/);
  if (!match) {
    return null;
  }
  const num = Number.parseFloat(match[1]);
  return Number.isFinite(num) ? num : null;
}

function parseViewBox(rawViewBox: string | undefined, width: number | null, height: number | null): ViewBox {
  if (rawViewBox) {
    const parts = rawViewBox
      .trim()
      .split(/[\s,]+/)
      .map((part) => Number.parseFloat(part));
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n)) && parts[2] > 0 && parts[3] > 0) {
      return {
        x: parts[0],
        y: parts[1],
        width: parts[2],
        height: parts[3],
      };
    }
  }
  return {
    x: 0,
    y: 0,
    width: width && width > 0 ? width : 960,
    height: height && height > 0 ? height : 540,
  };
}

function getAttr(node: OrderedNode, name: string): string | undefined {
  const attrs = node[':@'];
  if (!attrs) {
    return undefined;
  }
  const value = attrs[`@_${name}`];
  return value === undefined ? undefined : String(value);
}

function getTagName(node: OrderedNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ':@' && key !== '#text' && key !== '#comment' && key !== '?xml') {
      return key;
    }
  }
  return null;
}

function isHiddenByStyle(node: OrderedNode): boolean {
  const displayAttr = getAttr(node, 'display');
  if (displayAttr && displayAttr.trim().toLowerCase() === 'none') {
    return true;
  }
  const styleAttr = getAttr(node, 'style');
  if (styleAttr) {
    const match = styleAttr.match(/(?:^|;)\s*display\s*:\s*([^;]+)/i);
    if (match && match[1].trim().toLowerCase() === 'none') {
      return true;
    }
  }
  return false;
}

function countDrawableElements(children: OrderedNode[]): number {
  let count = 0;
  for (const child of children) {
    const tag = getTagName(child);
    if (!tag) {
      continue;
    }
    if (DRAWABLE_TAGS.has(tag)) {
      count += 1;
      continue;
    }
    const sub = child[tag];
    if (Array.isArray(sub) && tag !== 'defs') {
      if (tag === 'g' && getAttr(child, 'inkscape:groupmode') === 'layer') {
        continue;
      }
      count += countDrawableElements(sub as OrderedNode[]);
    }
  }
  return count;
}

export function parseSvgDocument(svgText: string): SvgInspectResult {
  const parsed = xmlParser.parse(svgText) as OrderedNode[];
  const warnings: string[] = [];

  const svgNode = parsed.find((node) => getTagName(node) === 'svg');
  if (!svgNode) {
    throw new Error('有効な <svg> ルート要素が見つかりません。');
  }

  const width = parseNumericLength(getAttr(svgNode, 'width'));
  const height = parseNumericLength(getAttr(svgNode, 'height'));
  const rawViewBox = getAttr(svgNode, 'viewBox');
  if (!rawViewBox) {
    warnings.push('viewBox 属性が未設定です。width/height または既定値 (960x540) にフォールバックします。');
  }
  const viewBox = parseViewBox(rawViewBox, width, height);

  const hasInkscapeNamespace = Boolean(getAttr(svgNode, 'xmlns:inkscape'));
  const hasSodipodiNamespace = Boolean(getAttr(svgNode, 'xmlns:sodipodi'));
  if (!hasInkscapeNamespace) {
    warnings.push('xmlns:inkscape 名前空間が宣言されていません。');
  }

  const layers: LayerInfo[] = [];
  const seenIds = new Set<string>();
  const duplicateIds = new Set<string>();

  function walk(nodes: OrderedNode[], depth: number, parentLayerId: string | null): void {
    for (const node of nodes) {
      const tag = getTagName(node);
      if (!tag) {
        continue;
      }

      const id = getAttr(node, 'id');
      if (id) {
        if (seenIds.has(id)) {
          duplicateIds.add(id);
        } else {
          seenIds.add(id);
        }
      }

      const children = Array.isArray(node[tag]) ? (node[tag] as OrderedNode[]) : [];
      const isLayer = tag === 'g' && getAttr(node, 'inkscape:groupmode') === 'layer';

      if (isLayer) {
        const layerId = id ?? `layer-auto-${layers.length + 1}`;
        if (!id) {
          warnings.push(`id がないレイヤーがあります（仮 ID: ${layerId}）。`);
        }
        const label = getAttr(node, 'inkscape:label') ?? layerId;
        layers.push({
          id: layerId,
          label,
          visible: !isHiddenByStyle(node),
          depth,
          parentId: parentLayerId,
          elementCount: countDrawableElements(children),
        });
        walk(children, depth + 1, layerId);
      } else if (children.length > 0 && tag !== 'defs') {
        walk(children, depth, parentLayerId);
      }
    }
  }

  const rootChildren = Array.isArray(svgNode.svg) ? (svgNode.svg as OrderedNode[]) : [];
  walk(rootChildren, 0, null);

  for (const dup of duplicateIds) {
    warnings.push(`重複している id があります: "${dup}"`);
  }
  if (layers.length === 0) {
    warnings.push('inkscape:groupmode="layer" を持つレイヤーが見つかりません。');
  }

  return {
    viewBox,
    width,
    height,
    hasInkscapeNamespace,
    hasSodipodiNamespace,
    layers,
    warnings,
  };
}

function setDisplayStyleInTag(openTag: string, visible: boolean): string {
  const nextDisplay = visible ? 'inline' : 'none';
  const styleMatch = openTag.match(/\bstyle=(["'])([\s\S]*?)\1/);

  if (styleMatch) {
    const quote = styleMatch[1];
    const currentStyle = styleMatch[2];
    const nextStyle = /(?:^|;)\s*display\s*:/i.test(currentStyle)
      ? currentStyle.replace(/(^|;)\s*display\s*:\s*[^;]*/i, `$1display:${nextDisplay}`)
      : `${currentStyle.trim().replace(/;?$/, ';')}display:${nextDisplay}`.replace(/^;/, '');
    return openTag.replace(styleMatch[0], `style=${quote}${nextStyle}${quote}`);
  }

  const displayAttrMatch = openTag.match(/\sdisplay=(["'])([\s\S]*?)\1/);
  if (displayAttrMatch) {
    return openTag.replace(displayAttrMatch[0], ` display="${nextDisplay}"`);
  }

  if (openTag.endsWith('/>')) {
    return `${openTag.slice(0, -2)} style="display:${nextDisplay}"/>`;
  }
  return `${openTag.slice(0, -1)} style="display:${nextDisplay}">`;
}

export function applyLayerVisibility(
  svgText: string,
  visibilityOverrides?: Record<string, boolean>,
): string {
  if (!visibilityOverrides || Object.keys(visibilityOverrides).length === 0) {
    return svgText;
  }

  return svgText.replace(/<g\b[^>]*>/g, (openTag) => {
    const idMatch = openTag.match(/\bid=(["'])([^"']+)\1/);
    if (!idMatch) {
      return openTag;
    }
    const id = idMatch[2];
    if (!Object.hasOwn(visibilityOverrides, id)) {
      return openTag;
    }
    return setDisplayStyleInTag(openTag, visibilityOverrides[id]);
  });
}

export function composeAnnotatedSvg(
  svgText: string,
  annotations: AnnotationItem[],
  viewBox: ViewBox,
  visibilityOverrides?: Record<string, boolean>,
): string {
  const withVisibility = applyLayerVisibility(svgText, visibilityOverrides);
  if (annotations.length === 0) {
    return withVisibility;
  }

  const overlay = buildAnnotationOverlayGroup(annotations, viewBox);
  const closeIndex = withVisibility.lastIndexOf('</svg>');
  if (closeIndex === -1) {
    throw new Error('SVG 内に閉じタグ </svg> が見つかりません。');
  }
  return `${withVisibility.slice(0, closeIndex)}\n  ${overlay}\n${withVisibility.slice(closeIndex)}`;
}

export interface ProofSheetComposeOptions {
  designId: string;
  background?: BackgroundMode;
  paperTheme?: PaperTheme;
  proofMargin?: number;
  visibilityOverrides?: Record<string, boolean>;
}

function stripXmlProlog(svgText: string): string {
  return svgText
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[\s\S]*?\?>\s*/i, '')
    .replace(/<!DOCTYPE[\s\S]*?>\s*/i, '')
    .trim();
}

function prepareNestedSvg(svgText: string, viewBox: ViewBox): string {
  const stripped = stripXmlProlog(svgText);
  return stripped.replace(/<svg\b[^>]*>/i, (openTag) => {
    const cleaned = openTag
      .replace(/\s(?:x|y|width|height|viewBox|overflow)=(["'])[\s\S]*?\1/gi, '')
      .replace(/\/?>$/, '');
    return `${cleaned} x="${viewBox.x}" y="${viewBox.y}" width="${viewBox.width}" height="${viewBox.height}" viewBox="${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}" overflow="hidden">`;
  });
}

function buildCropMarks(vb: ViewBox, stroke: string): string {
  const gap = 10;
  const len = 24;
  const x0 = vb.x;
  const y0 = vb.y;
  const x1 = vb.x + vb.width;
  const y1 = vb.y + vb.height;
  return [
    `<g id="agent-ink-proof-crop-marks" fill="none" stroke="${stroke}" stroke-width="1.5" stroke-linecap="square">`,
    // top-left
    `<path d="M ${x0 - gap - len} ${y0} H ${x0 - gap} M ${x0} ${y0 - gap - len} V ${y0 - gap}" />`,
    // top-right
    `<path d="M ${x1 + gap} ${y0} H ${x1 + gap + len} M ${x1} ${y0 - gap - len} V ${y0 - gap}" />`,
    // bottom-left
    `<path d="M ${x0 - gap - len} ${y1} H ${x0 - gap} M ${x0} ${y1 + gap} V ${y1 + gap + len}" />`,
    // bottom-right
    `<path d="M ${x1 + gap} ${y1} H ${x1 + gap + len} M ${x1} ${y1 + gap} V ${y1 + gap + len}" />`,
    `<rect x="${x0}" y="${y0}" width="${vb.width}" height="${vb.height}" stroke-opacity="0.35" stroke-width="1" />`,
    '</g>',
  ].join('\n  ');
}

export function composeProofSheetSvg(
  svgText: string,
  annotations: AnnotationItem[],
  designViewBox: ViewBox,
  options: ProofSheetComposeOptions,
): string {
  const layout = computeProofSheetLayout(designViewBox, options.proofMargin);
  const { margin, sheetViewBox: sheet } = layout;
  const paperTheme = options.paperTheme ?? 'white';
  const paper = PAPER_THEMES[paperTheme] ?? PAPER_THEMES.white;
  const background = options.background ?? 'dark';

  const withVisibility = applyLayerVisibility(svgText, options.visibilityOverrides);
  const nestedSvg = prepareNestedSvg(withVisibility, designViewBox);

  const designBgFill =
    background === 'checker'
      ? 'url(#agent-ink-proof-checker)'
      : background === 'white'
        ? '#ffffff'
        : background === 'cream'
          ? '#f7f1e3'
          : '#14171f';

  const headerFontSize = Math.max(12, Math.min(20, Math.round(margin * 0.14)));
  const headerY = designViewBox.y - Math.max(24, Math.round(margin * 0.28));
  const headerLine =
    margin >= 36
      ? `<text id="agent-ink-proof-header" x="${designViewBox.x}" y="${headerY}" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-size="${headerFontSize}" font-weight="600" fill="${paper.headerText}" letter-spacing="0.4">agent-ink proof · ${escapeXml(options.designId)} · ${Math.round(designViewBox.width)}×${Math.round(designViewBox.height)}</text>`
      : '';

  const defsBlock =
    background === 'checker'
      ? [
          '<defs>',
          '  <pattern id="agent-ink-proof-checker" width="24" height="24" patternUnits="userSpaceOnUse">',
          '    <rect width="24" height="24" fill="#eceef2" />',
          '    <rect width="12" height="12" fill="#cfd4dc" />',
          '    <rect x="12" y="12" width="12" height="12" fill="#cfd4dc" />',
          '  </pattern>',
          '</defs>',
        ].join('\n  ')
      : '';

  const overlay = buildAnnotationOverlayGroup(annotations, designViewBox);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg"`,
    `     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"`,
    `     xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"`,
    `     viewBox="${sheet.x} ${sheet.y} ${sheet.width} ${sheet.height}"`,
    `     width="${sheet.width}"`,
    `     height="${sheet.height}">`,
    defsBlock ? `  ${defsBlock}` : '',
    `  <rect id="agent-ink-proof-paper" x="${sheet.x}" y="${sheet.y}" width="${sheet.width}" height="${sheet.height}" fill="${paper.paperBg}" />`,
    headerLine ? `  ${headerLine}` : '',
    `  <rect id="agent-ink-proof-design-bg" x="${designViewBox.x}" y="${designViewBox.y}" width="${designViewBox.width}" height="${designViewBox.height}" fill="${designBgFill}" />`,
    `  ${buildCropMarks(designViewBox, paper.cropMark)}`,
    `  ${nestedSvg}`,
    `  ${overlay}`,
    '</svg>',
    '',
  ]
    .filter((line) => line !== '')
    .join('\n');
}
