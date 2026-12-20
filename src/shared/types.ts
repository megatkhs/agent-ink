export interface ViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BackgroundMode = 'checker' | 'white' | 'cream' | 'dark';

export type PaperTheme = 'white' | 'cream' | 'dark';

export interface ProofSheetLayout {
  designViewBox: ViewBox;
  margin: number;
  sheetViewBox: ViewBox;
}

export interface LayerInfo {
  id: string;
  label: string;
  visible: boolean;
  depth: number;
  parentId: string | null;
  elementCount: number;
}

export interface SvgInspectResult {
  viewBox: ViewBox;
  width: number | null;
  height: number | null;
  hasInkscapeNamespace: boolean;
  hasSodipodiNamespace: boolean;
  layers: LayerInfo[];
  warnings: string[];
}

export type AnnotationColorId = 'red' | 'blue' | 'green' | 'amber';

export interface AnnotationColorMeta {
  hex: string;
  label: string;
  meaning: string;
}

export const ANNOTATION_COLORS: Record<AnnotationColorId, AnnotationColorMeta> = {
  red: {
    hex: '#ef4444',
    label: '赤',
    meaning: '要修正・位置ズレ',
  },
  blue: {
    hex: '#3b82f6',
    label: '青',
    meaning: '確認・質問・提案',
  },
  green: {
    hex: '#10b981',
    label: '緑',
    meaning: 'OK・採用したい点',
  },
  amber: {
    hex: '#f59e0b',
    label: '黄',
    meaning: 'バランス・装飾・配色調整',
  },
};

export interface OverlappingLayerRef {
  id: string;
  label: string;
}

interface AnnotationBase {
  id: string;
  number: number;
  color: AnnotationColorId;
  note: string;
  createdAt: string;
  bbox: BBox;
  overlappingLayers: OverlappingLayerRef[];
  overlappingElements: string[];
}

export interface StrokeAnnotation extends AnnotationBase {
  kind: 'stroke';
  strokeWidth: number;
  penStyle?: 'pen' | 'marker';
  showBadge?: boolean;
  /** [x, y, pressure] in viewBox coordinates */
  points: Array<[number, number, number]>;
}

export interface BoxAnnotation extends AnnotationBase {
  kind: 'box';
}

export interface PinAnnotation extends AnnotationBase {
  kind: 'pin';
  x: number;
  y: number;
}

export type AnnotationItem = StrokeAnnotation | BoxAnnotation | PinAnnotation;

export interface AnnotationPayload {
  schemaVersion: 1;
  designId: string;
  sourcePath: string;
  exportedAt: string;
  background: BackgroundMode;
  paperTheme?: PaperTheme;
  proofMargin?: number;
  viewBox: ViewBox;
  layers: LayerInfo[];
  annotations: AnnotationItem[];
  summaryNote: string;
  visibilityOverrides?: Record<string, boolean>;
}

export interface FontSpec {
  family: string;
  weights?: number[];
  italic?: boolean;
}

export interface CachedFontFace {
  family: string;
  weight: number;
  style: 'normal' | 'italic';
  fileName: string;
  sourceUrl: string;
  provider: 'google-fonts' | 'local';
  bytes: number;
  fetchedAt: string;
}

export interface FontManifest {
  schemaVersion: 1;
  faces: CachedFontFace[];
}

export interface FontsStatusResponse {
  declared: Array<{
    family: string;
    weights: number[];
    italic: boolean;
    sources: string[];
  }>;
  cached: CachedFontFace[];
  missing: Array<{
    family: string;
    weight: number;
    style: 'normal' | 'italic';
  }>;
}

export interface DesignVersionInfo {
  id: string;
  label: string;
  relativePath: string;
  updatedAt: string;
}

export interface DesignSummary {
  id: string;
  title: string;
  description: string;
  defaultBackground: BackgroundMode;
  fonts: FontSpec[];
  sourcePath: string;
  updatedAt: string;
  layerCount: number;
  viewBox: ViewBox;
  history: DesignVersionInfo[];
  hasLatestAnnotation: boolean;
}

export interface DesignSourceResponse {
  id: string;
  version: string;
  sourcePath: string;
  svgText: string;
  inspect: SvgInspectResult;
  updatedAt: string;
}

export interface ExportAnnotationResponse {
  designId: string;
  timestampDir: string;
  pngPath: string;
  jsonPath: string;
  mdPath: string;
  latestPngUrl: string;
  latestJsonUrl: string;
  latestMdUrl: string;
  markdown: string;
}
