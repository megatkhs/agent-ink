import { XMLParser } from 'fast-xml-parser';
import { buildAnnotationOverlayGroup } from '../shared/annotation-svg.ts';
import type { AnnotationItem, LayerInfo, SvgInspectResult, ViewBox } from '../shared/types.ts';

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
