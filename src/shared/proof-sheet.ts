import type { BBox, PaperTheme, ProofSheetLayout, ViewBox } from './types.ts';

export interface PaperThemeMeta {
  label: string;
  paperBg: string;
  border: string;
  cropMark: string;
  headerText: string;
}

export const PAPER_THEMES: Record<PaperTheme, PaperThemeMeta> = {
  white: {
    label: '白紙',
    paperBg: '#faf9f5',
    border: '#d8d4c8',
    cropMark: '#9a9486',
    headerText: '#7a756a',
  },
  cream: {
    label: 'クリーム紙',
    paperBg: '#f6efe0',
    border: '#d7ccb4',
    cropMark: '#968a73',
    headerText: '#786e5b',
  },
  dark: {
    label: '暗色シート',
    paperBg: '#181c26',
    border: '#31384a',
    cropMark: '#636d85',
    headerText: '#8c96ad',
  },
};

export const DEFAULT_PROOF_MARGIN_RATIO = 0.22;

export function computeProofSheetLayout(
  designViewBox: ViewBox,
  marginOverride?: number,
): ProofSheetLayout {
  const margin =
    typeof marginOverride === 'number' && Number.isFinite(marginOverride) && marginOverride >= 0
      ? Math.round(marginOverride)
      : Math.round(Math.max(designViewBox.width, designViewBox.height) * DEFAULT_PROOF_MARGIN_RATIO);

  return {
    designViewBox,
    margin,
    sheetViewBox: {
      x: designViewBox.x - margin,
      y: designViewBox.y - margin,
      width: designViewBox.width + margin * 2,
      height: designViewBox.height + margin * 2,
    },
  };
}

export function distancePointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-6) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

function orientation(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const o1 = orientation(ax, ay, bx, by, cx, cy);
  const o2 = orientation(ax, ay, bx, by, dx, dy);
  const o3 = orientation(cx, cy, dx, dy, ax, ay);
  const o4 = orientation(cx, cy, dx, dy, bx, by);
  if ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) {
    if ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0)) {
      return true;
    }
  }
  return false;
}

export function doesEraserSegmentHitPoints(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  points: Array<[number, number, number]>,
  radius: number,
): boolean {
  if (points.length === 0) {
    return false;
  }
  if (points.length === 1) {
    return distancePointToSegment(points[0][0], points[0][1], ax, ay, bx, by) <= radius;
  }

  for (let i = 0; i < points.length - 1; i += 1) {
    const p1 = points[i];
    const p2 = points[i + 1];
    if (segmentsIntersect(ax, ay, bx, by, p1[0], p1[1], p2[0], p2[1])) {
      return true;
    }
    if (
      distancePointToSegment(p1[0], p1[1], ax, ay, bx, by) <= radius ||
      distancePointToSegment(p2[0], p2[1], ax, ay, bx, by) <= radius ||
      distancePointToSegment(ax, ay, p1[0], p1[1], p2[0], p2[1]) <= radius ||
      distancePointToSegment(bx, by, p1[0], p1[1], p2[0], p2[1]) <= radius
    ) {
      return true;
    }
  }
  return false;
}

export type MarginRegionLabel = '上余白' | '下余白' | '左余白' | '右余白';

export function classifyMarginRegions(bbox: BBox, designViewBox: ViewBox): MarginRegionLabel[] {
  const regions: MarginRegionLabel[] = [];
  if (bbox.y < designViewBox.y) {
    regions.push('上余白');
  }
  if (bbox.y + bbox.height > designViewBox.y + designViewBox.height) {
    regions.push('下余白');
  }
  if (bbox.x < designViewBox.x) {
    regions.push('左余白');
  }
  if (bbox.x + bbox.width > designViewBox.x + designViewBox.width) {
    regions.push('右余白');
  }
  return regions;
}
