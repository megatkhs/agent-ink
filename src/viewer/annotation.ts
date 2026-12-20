import { buildAnnotationOverlayInner, escapeXml, getViewBoxUnit, strokePointsToSvgPath } from '../shared/annotation-svg.ts';
import {
  ANNOTATION_COLORS,
  type AnnotationColorId,
  type AnnotationItem,
  type BBox,
  type LayerInfo,
  type OverlappingLayerRef,
  type ViewBox,
} from '../shared/types.ts';
import {
  clientPointToViewBox,
  computeWheelZoomFactor,
  elementRectToViewBoxBBox,
} from '../shared/viewport-math.ts';
import type { ViewportController } from './viewport.ts';

export type AnnotationTool = 'view' | 'pen' | 'box' | 'pin';

const INKSCAPE_NS = 'http://www.inkscape.org/namespaces/inkscape';
const DRAWABLE_SELECTOR = 'path, rect, circle, ellipse, polygon, polyline, line, text, image, use';

interface TouchPoint {
  x: number;
  y: number;
}

function rectsIntersect(a: BBox, b: BBox): boolean {
  return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
}

function computePointsBBox(points: Array<[number, number, number]>, pad: number): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    x: minX - pad,
    y: minY - pad,
    width: Math.max(1, maxX - minX + pad * 2),
    height: Math.max(1, maxY - minY + pad * 2),
  };
}

function getElementBBoxInSvg(
  el: SVGGraphicsElement,
  rootSvg: SVGSVGElement,
  viewBox: ViewBox,
): BBox | null {
  const rootBoxEl = rootSvg.closest('.artboard') ?? rootSvg;
  return elementRectToViewBoxBBox(
    el.getBoundingClientRect(),
    rootBoxEl.getBoundingClientRect(),
    viewBox,
  );
}

function isLayerVisibleInDom(layerEl: SVGGElement): boolean {
  const inlineDisplay = layerEl.style.display;
  if (inlineDisplay === 'none') {
    return false;
  }
  const computed = window.getComputedStyle(layerEl);
  return computed.display !== 'none' && computed.visibility !== 'hidden';
}

export class AnnotationController {
  private readonly stage: HTMLElement;
  private readonly viewport: ViewportController;
  private readonly getOverlays: () => SVGSVGElement[];
  private readonly getActiveOverlay: () => SVGSVGElement;
  private readonly getActiveContainer: (clientX?: number, clientY?: number) => HTMLElement;
  private readonly getActiveSourceSvg: () => SVGSVGElement | null;
  private readonly getViewBox: () => ViewBox;
  private readonly getLayers: () => LayerInfo[];
  private readonly onChange: (items: AnnotationItem[]) => void;

  private items: AnnotationItem[] = [];
  private undoStack: AnnotationItem[][] = [];
  private redoStack: AnnotationItem[][] = [];

  private tool: AnnotationTool = 'view';
  private lastDrawTool: Exclude<AnnotationTool, 'view'> = 'pen';
  private color: AnnotationColorId = 'red';
  private strokeWidth = 5;
  private pencilOnly = true;
  private spacePanning = false;
  private nextNumber = 1;

  // Active interaction state
  private activeTouches = new Map<number, TouchPoint>();
  private isPinching = false;
  private lastPinchDistance = 0;
  private lastPinchCenter: TouchPoint | null = null;
  private panPointerId: number | null = null;
  private lastPanPoint: TouchPoint | null = null;

  private drawingPointerId: number | null = null;
  private drawingTool: Exclude<AnnotationTool, 'view'> | null = null;
  private draftPoints: Array<[number, number, number]> = [];
  private draftBoxStart: { x: number; y: number } | null = null;
  private draftBoxCurrent: { x: number; y: number } | null = null;

  constructor(options: {
    stage: HTMLElement;
    viewport: ViewportController;
    getOverlays: () => SVGSVGElement[];
    getActiveOverlay: () => SVGSVGElement;
    getActiveContainer: (clientX?: number, clientY?: number) => HTMLElement;
    getActiveSourceSvg: () => SVGSVGElement | null;
    getViewBox: () => ViewBox;
    getLayers: () => LayerInfo[];
    onChange: (items: AnnotationItem[]) => void;
  }) {
    this.stage = options.stage;
    this.viewport = options.viewport;
    this.getOverlays = options.getOverlays;
    this.getActiveOverlay = options.getActiveOverlay;
    this.getActiveContainer = options.getActiveContainer;
    this.getActiveSourceSvg = options.getActiveSourceSvg;
    this.getViewBox = options.getViewBox;
    this.getLayers = options.getLayers;
    this.onChange = options.onChange;

    this.bindEvents();
  }

  getItems(): AnnotationItem[] {
    return this.items.map((item) => structuredClone(item));
  }

  setItems(items: AnnotationItem[]): void {
    this.items = items.map((item) => structuredClone(item));
    this.undoStack = [];
    this.redoStack = [];
    this.nextNumber =
      this.items.reduce((max, item) => Math.max(max, item.number), 0) + 1;
    this.renderOverlays();
    this.onChange(this.getItems());
  }

  setTool(tool: AnnotationTool): void {
    this.tool = tool;
    if (tool !== 'view') {
      this.lastDrawTool = tool;
    }
  }

  getTool(): AnnotationTool {
    return this.tool;
  }

  setColor(color: AnnotationColorId): void {
    this.color = color;
  }

  setStrokeWidth(width: number): void {
    this.strokeWidth = width;
  }

  setPencilOnly(value: boolean): void {
    this.pencilOnly = value;
  }

  setSpacePanning(value: boolean): void {
    this.spacePanning = value;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  private pushHistory(): void {
    this.undoStack.push(this.items.map((item) => structuredClone(item)));
    if (this.undoStack.length > 60) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (!prev) {
      return;
    }
    this.redoStack.push(this.items.map((item) => structuredClone(item)));
    this.items = prev;
    this.renderOverlays();
    this.onChange(this.getItems());
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next) {
      return;
    }
    this.undoStack.push(this.items.map((item) => structuredClone(item)));
    this.items = next;
    this.renderOverlays();
    this.onChange(this.getItems());
  }

  updateNote(id: string, note: string): void {
    const target = this.items.find((item) => item.id === id);
    if (!target) {
      return;
    }
    // Note 更新では DOM 再描画（onChange -> renderAnnotationList）を発生させず、
    // 入力中の textarea のフォーカスと Windows / macOS / iPadOS IME 変換状態を保つ。
    target.note = note;
  }

  deleteItem(id: string): void {
    if (!this.items.some((item) => item.id === id)) {
      return;
    }
    this.pushHistory();
    this.items = this.items.filter((item) => item.id !== id);
    this.renderOverlays();
    this.onChange(this.getItems());
  }

  clearAll(): void {
    if (this.items.length === 0) {
      return;
    }
    this.pushHistory();
    this.items = [];
    this.nextNumber = 1;
    this.renderOverlays();
    this.onChange(this.getItems());
  }

  syncOverlayViewBox(viewBox: ViewBox): void {
    const vbAttr = `${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}`;
    for (const overlay of this.getOverlays()) {
      overlay.setAttribute('viewBox', vbAttr);
    }
    this.renderOverlays();
  }

  renderOverlays(): void {
    const viewBox = this.getViewBox();
    const baseInner = buildAnnotationOverlayInner(this.items, viewBox);
    const previewInner = this.buildPreviewSvg(viewBox);
    const content = previewInner ? `${baseInner}\n  ${previewInner}` : baseInner;
    for (const overlay of this.getOverlays()) {
      overlay.innerHTML = content;
    }
  }

  private buildPreviewSvg(viewBox: ViewBox): string {
    if (!this.drawingTool) {
      return '';
    }
    const unit = getViewBoxUnit(viewBox);
    const hex = ANNOTATION_COLORS[this.color].hex;

    if (this.drawingTool === 'pen' && this.draftPoints.length > 0) {
      const d = strokePointsToSvgPath(this.draftPoints);
      const w = Math.max(1.5, this.strokeWidth) * unit;
      return [
        `<g opacity="0.88">`,
        `<path d="${d}" fill="none" stroke="#ffffff" stroke-width="${(w + 3 * unit).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" />`,
        `<path d="${d}" fill="none" stroke="${hex}" stroke-width="${w.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" />`,
        `</g>`,
      ].join('');
    }

    if (this.drawingTool === 'box' && this.draftBoxStart && this.draftBoxCurrent) {
      const x = Math.min(this.draftBoxStart.x, this.draftBoxCurrent.x);
      const y = Math.min(this.draftBoxStart.y, this.draftBoxCurrent.y);
      const w = Math.abs(this.draftBoxCurrent.x - this.draftBoxStart.x);
      const h = Math.abs(this.draftBoxCurrent.y - this.draftBoxStart.y);
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${(4 * unit).toFixed(1)}" fill="${hex}" fill-opacity="0.16" stroke="${hex}" stroke-width="${(3 * unit).toFixed(1)}" stroke-dasharray="${escapeXml(`${(8 * unit).toFixed(1)} ${(5 * unit).toFixed(1)}`)}" />`;
    }

    return '';
  }

  private clientToViewBox(clientX: number, clientY: number): { x: number; y: number } | null {
    const overlay = this.getActiveOverlay();
    const boxEl = overlay.parentElement ?? overlay;
    return clientPointToViewBox(clientX, clientY, boxEl.getBoundingClientRect(), this.getViewBox());
  }

  private detectOverlaps(bbox: BBox): {
    overlappingLayers: OverlappingLayerRef[];
    overlappingElements: string[];
  } {
    const rootSvg = this.getActiveSourceSvg();
    if (!rootSvg) {
      return { overlappingLayers: [], overlappingElements: [] };
    }

    const layerMetaMap = new Map(this.getLayers().map((l) => [l.id, l]));
    const allGroups = Array.from(rootSvg.querySelectorAll('g'));
    const layerGroups = allGroups.filter(
      (g) => g.getAttributeNS(INKSCAPE_NS, 'groupmode') === 'layer' || g.getAttribute('inkscape:groupmode') === 'layer',
    ) as SVGGElement[];

    const overlappingLayers: OverlappingLayerRef[] = [];
    const seenLayers = new Set<string>();
    const overlappingElements: string[] = [];
    const seenElements = new Set<string>();

    const viewBox = this.getViewBox();
    // 手前（DOM 後ろ側）から順に判定
    for (let i = layerGroups.length - 1; i >= 0; i -= 1) {
      const layerEl = layerGroups[i];
      if (!isLayerVisibleInDom(layerEl)) {
        continue;
      }
      const layerId = layerEl.getAttribute('data-orig-id') ?? layerEl.getAttribute('id') ?? '';
      const layerLabel =
        layerMetaMap.get(layerId)?.label ??
        layerEl.getAttributeNS(INKSCAPE_NS, 'label') ??
        layerEl.getAttribute('inkscape:label') ??
        layerId;

      const drawables = Array.from(layerEl.querySelectorAll(DRAWABLE_SELECTOR)) as SVGGraphicsElement[];
      let layerHit = false;

      for (const el of drawables) {
        // 入れ子の別レイヤーに属する要素は除外
        const closestLayer = el.closest('g[inkscape\\:groupmode="layer"]');
        if (closestLayer && closestLayer !== layerEl) {
          continue;
        }
        const elBox = getElementBBoxInSvg(el, rootSvg, viewBox);
        if (!elBox || !rectsIntersect(bbox, elBox)) {
          continue;
        }
        layerHit = true;
        const elemId = el.getAttribute('data-orig-id') ?? el.getAttribute('id');
        if (elemId && !seenElements.has(elemId) && overlappingElements.length < 8) {
          seenElements.add(elemId);
          overlappingElements.push(elemId);
        }
      }

      if (layerHit && layerId && !seenLayers.has(layerId)) {
        seenLayers.add(layerId);
        overlappingLayers.push({ id: layerId, label: layerLabel });
      }
    }

    return { overlappingLayers, overlappingElements };
  }

  private cancelDraft(): void {
    this.drawingPointerId = null;
    this.drawingTool = null;
    this.draftPoints = [];
    this.draftBoxStart = null;
    this.draftBoxCurrent = null;
    this.renderOverlays();
  }

  private resolveDrawTool(e: PointerEvent): Exclude<AnnotationTool, 'view'> | null {
    if (e.pointerType === 'pen') {
      return this.tool === 'view' ? this.lastDrawTool : this.tool;
    }

    if (e.pointerType === 'touch') {
      if (this.pencilOnly || this.tool === 'view') {
        return null;
      }
      return this.tool;
    }

    // mouse
    if (this.spacePanning || e.button === 1 || e.button === 2 || this.tool === 'view') {
      return null;
    }
    return this.tool;
  }

  private createAnnotationId(): string {
    return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  private bindEvents(): void {
    this.stage.addEventListener('pointerdown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.floating-toolbar, .slider-handle, .drawer')) {
        return;
      }

      if (e.pointerType === 'touch') {
        this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try {
          this.stage.setPointerCapture(e.pointerId);
        } catch {
          // ignore capture failure on synthetic/cancelled pointers
        }
        if (this.activeTouches.size >= 2) {
          // パームリジェクション / 2本指ピンチ優先
          this.isPinching = true;
          this.cancelDraft();
          this.panPointerId = null;
          this.lastPanPoint = null;
          const pts = Array.from(this.activeTouches.values());
          this.lastPinchDistance = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          this.lastPinchCenter = {
            x: (pts[0].x + pts[1].x) / 2,
            y: (pts[0].y + pts[1].y) / 2,
          };
          e.preventDefault();
          return;
        }
        if (this.isPinching) {
          e.preventDefault();
          return;
        }
      }

      const drawTool = this.resolveDrawTool(e);
      if (drawTool) {
        const pt = this.clientToViewBox(e.clientX, e.clientY);
        if (!pt) {
          return;
        }
        e.preventDefault();
        this.stage.setPointerCapture(e.pointerId);

        if (drawTool === 'pin') {
          const unit = getViewBoxUnit(this.getViewBox());
          const radius = 14 * unit;
          const bbox: BBox = {
            x: pt.x - radius,
            y: pt.y - radius,
            width: radius * 2,
            height: radius * 2,
          };
          const overlaps = this.detectOverlaps(bbox);
          this.pushHistory();
          this.items.push({
            id: this.createAnnotationId(),
            number: this.nextNumber++,
            kind: 'pin',
            color: this.color,
            x: pt.x,
            y: pt.y,
            bbox,
            note: '',
            createdAt: new Date().toISOString(),
            ...overlaps,
          });
          this.renderOverlays();
          this.onChange(this.getItems());
          return;
        }

        this.drawingPointerId = e.pointerId;
        this.drawingTool = drawTool;
        if (drawTool === 'pen') {
          const pressure = e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5;
          this.draftPoints = [[pt.x, pt.y, Math.round(pressure * 100) / 100]];
        } else {
          this.draftBoxStart = pt;
          this.draftBoxCurrent = pt;
        }
        this.renderOverlays();
        return;
      }

      // Pan mode
      if (this.panPointerId === null) {
        this.panPointerId = e.pointerId;
        this.lastPanPoint = { x: e.clientX, y: e.clientY };
        this.stage.setPointerCapture(e.pointerId);
        e.preventDefault();
      }
    });

    this.stage.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' && this.activeTouches.has(e.pointerId)) {
        this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.activeTouches.size >= 2) {
          const pts = Array.from(this.activeTouches.values());
          const distance = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          const center = {
            x: (pts[0].x + pts[1].x) / 2,
            y: (pts[0].y + pts[1].y) / 2,
          };
          if (this.lastPinchCenter) {
            this.viewport.panBy(center.x - this.lastPinchCenter.x, center.y - this.lastPinchCenter.y);
          }
          if (this.lastPinchDistance > 0 && distance > 0) {
            this.viewport.zoomAt(
              distance / this.lastPinchDistance,
              center.x,
              center.y,
              this.getActiveContainer(center.x, center.y),
            );
          }
          this.lastPinchDistance = distance;
          this.lastPinchCenter = center;
          e.preventDefault();
          return;
        }
        if (this.isPinching) {
          e.preventDefault();
          return;
        }
      }

      if (this.drawingPointerId === e.pointerId && this.drawingTool) {
        const pt = this.clientToViewBox(e.clientX, e.clientY);
        if (!pt) {
          return;
        }
        e.preventDefault();

        if (this.drawingTool === 'pen') {
          const last = this.draftPoints[this.draftPoints.length - 1];
          if (!last || Math.hypot(pt.x - last[0], pt.y - last[1]) >= 1.2) {
            const pressure = e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5;
            this.draftPoints.push([pt.x, pt.y, Math.round(pressure * 100) / 100]);
            this.renderOverlays();
          }
        } else if (this.drawingTool === 'box') {
          this.draftBoxCurrent = pt;
          this.renderOverlays();
        }
        return;
      }

      if (this.panPointerId === e.pointerId && this.lastPanPoint) {
        const dx = e.clientX - this.lastPanPoint.x;
        const dy = e.clientY - this.lastPanPoint.y;
        this.lastPanPoint = { x: e.clientX, y: e.clientY };
        this.viewport.panBy(dx, dy);
        e.preventDefault();
      }
    });

    const handlePointerEnd = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        this.activeTouches.delete(e.pointerId);
        if (this.activeTouches.size < 2) {
          this.lastPinchDistance = 0;
          this.lastPinchCenter = null;
        }
        if (this.activeTouches.size === 0) {
          this.isPinching = false;
        }
      }

      if (this.stage.hasPointerCapture(e.pointerId)) {
        this.stage.releasePointerCapture(e.pointerId);
      }

      if (this.drawingPointerId === e.pointerId && this.drawingTool) {
        const tool = this.drawingTool;
        const unit = getViewBoxUnit(this.getViewBox());

        if (tool === 'pen' && this.draftPoints.length > 0) {
          const pad = Math.max(4, this.strokeWidth * 0.8) * unit;
          const bbox = computePointsBBox(this.draftPoints, pad);
          const overlaps = this.detectOverlaps(bbox);
          this.pushHistory();
          this.items.push({
            id: this.createAnnotationId(),
            number: this.nextNumber++,
            kind: 'stroke',
            color: this.color,
            strokeWidth: this.strokeWidth,
            points: this.draftPoints,
            bbox,
            note: '',
            createdAt: new Date().toISOString(),
            ...overlaps,
          });
          this.onChange(this.getItems());
        } else if (tool === 'box' && this.draftBoxStart && this.draftBoxCurrent) {
          const x = Math.min(this.draftBoxStart.x, this.draftBoxCurrent.x);
          const y = Math.min(this.draftBoxStart.y, this.draftBoxCurrent.y);
          const width = Math.abs(this.draftBoxCurrent.x - this.draftBoxStart.x);
          const height = Math.abs(this.draftBoxCurrent.y - this.draftBoxStart.y);
          if (width >= 6 * unit || height >= 6 * unit) {
            const bbox: BBox = {
              x,
              y,
              width: Math.max(8 * unit, width),
              height: Math.max(8 * unit, height),
            };
            const overlaps = this.detectOverlaps(bbox);
            this.pushHistory();
            this.items.push({
              id: this.createAnnotationId(),
              number: this.nextNumber++,
              kind: 'box',
              color: this.color,
              bbox,
              note: '',
              createdAt: new Date().toISOString(),
              ...overlaps,
            });
            this.onChange(this.getItems());
          }
        }

        this.cancelDraft();
        return;
      }

      if (this.panPointerId === e.pointerId) {
        this.panPointerId = null;
        this.lastPanPoint = null;
      }
    };

    this.stage.addEventListener('pointerup', handlePointerEnd);
    this.stage.addEventListener('pointercancel', handlePointerEnd);

    this.stage.addEventListener(
      'wheel',
      (e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest('.drawer, .floating-toolbar')) {
          return;
        }
        e.preventDefault();
        const factor = computeWheelZoomFactor(e.deltaY, e.ctrlKey);
        this.viewport.zoomAt(factor, e.clientX, e.clientY, this.getActiveContainer(e.clientX, e.clientY));
      },
      { passive: false },
    );

    // iPadOS Safari でブラウザ標準ピンチズームが二重発動しないよう抑止
    for (const evtName of ['gesturestart', 'gesturechange', 'gestureend'] as const) {
      this.stage.addEventListener(
        evtName,
        (e) => {
          e.preventDefault();
        },
        { passive: false },
      );
    }

    // iPad Safari でペン長押しメニューが出ないよう抑止
    this.stage.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });
  }
}
