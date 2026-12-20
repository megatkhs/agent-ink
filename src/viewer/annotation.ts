import {
  buildAnnotationOverlayInner,
  escapeXml,
  getStrokeRenderWidth,
  getViewBoxUnit,
  strokePointsToSvgPath,
} from '../shared/annotation-svg.ts';
import { classifyMarginRegions, doesEraserSegmentHitPoints } from '../shared/proof-sheet.ts';
import {
  ANNOTATION_COLORS,
  type AnnotationColorId,
  type AnnotationItem,
  type BBox,
  type LayerInfo,
  type OverlappingLayerRef,
  type ProofSheetLayout,
  type ViewBox,
} from '../shared/types.ts';
import {
  clientPointToViewBox,
  computeWheelZoomFactor,
  elementRectToViewBoxBBox,
} from '../shared/viewport-math.ts';
import type { ViewportController } from './viewport.ts';

export type AnnotationTool = 'pen' | 'marker' | 'eraser' | 'view' | 'box' | 'pin';

const INKSCAPE_NS = 'http://www.inkscape.org/namespaces/inkscape';
const DRAWABLE_SELECTOR = 'path, rect, circle, ellipse, polygon, polyline, line, text, image, use';
const SVG_NS = 'http://www.w3.org/2000/svg';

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

function getElementBBoxInDesign(
  el: SVGGraphicsElement,
  rootSvg: SVGSVGElement,
  designViewBox: ViewBox,
): BBox | null {
  const frameEl = rootSvg.closest('.design-frame') ?? rootSvg;
  return elementRectToViewBoxBBox(
    el.getBoundingClientRect(),
    frameEl.getBoundingClientRect(),
    designViewBox,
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

function getOverlayLayer(overlay: SVGSVGElement, name: 'committed' | 'draft'): SVGGElement | null {
  return overlay.querySelector(`g[data-layer="${name}"]`);
}

export class AnnotationController {
  private readonly stage: HTMLElement;
  private readonly viewport: ViewportController;
  private readonly getOverlays: () => SVGSVGElement[];
  private readonly getActiveOverlay: () => SVGSVGElement;
  private readonly getActiveContainer: (clientX?: number, clientY?: number) => HTMLElement;
  private readonly getActiveSourceSvg: () => SVGSVGElement | null;
  private readonly getSheetLayout: () => ProofSheetLayout;
  private readonly getLayers: () => LayerInfo[];
  private readonly onChange: (items: AnnotationItem[]) => void;

  private items: AnnotationItem[] = [];
  private undoStack: AnnotationItem[][] = [];
  private redoStack: AnnotationItem[][] = [];

  private tool: AnnotationTool = 'pen';
  private lastDrawTool: Exclude<AnnotationTool, 'view'> = 'pen';
  private color: AnnotationColorId = 'red';
  private strokeWidth = 4;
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
  private draftPathEls: SVGPathElement[] = [];
  private draftBoxEls: SVGRectElement[] = [];

  // Eraser drag state (1 drag = 1 undo snapshot)
  private eraserLastPoint: { x: number; y: number } | null = null;
  private eraserUndoPushed = false;
  private eraserDidDelete = false;

  constructor(options: {
    stage: HTMLElement;
    viewport: ViewportController;
    getOverlays: () => SVGSVGElement[];
    getActiveOverlay: () => SVGSVGElement;
    getActiveContainer: (clientX?: number, clientY?: number) => HTMLElement;
    getActiveSourceSvg: () => SVGSVGElement | null;
    getSheetLayout: () => ProofSheetLayout;
    getLayers: () => LayerInfo[];
    onChange: (items: AnnotationItem[]) => void;
  }) {
    this.stage = options.stage;
    this.viewport = options.viewport;
    this.getOverlays = options.getOverlays;
    this.getActiveOverlay = options.getActiveOverlay;
    this.getActiveContainer = options.getActiveContainer;
    this.getActiveSourceSvg = options.getActiveSourceSvg;
    this.getSheetLayout = options.getSheetLayout;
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
    this.nextNumber = this.items.reduce((max, item) => Math.max(max, item.number), 0) + 1;
    this.renderCommittedOverlays();
    this.clearDraftOverlays();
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
    if (this.undoStack.length > 80) {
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
    this.renderCommittedOverlays();
    this.onChange(this.getItems());
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next) {
      return;
    }
    this.undoStack.push(this.items.map((item) => structuredClone(item)));
    this.items = next;
    this.renderCommittedOverlays();
    this.onChange(this.getItems());
  }

  updateNote(id: string, note: string): void {
    const target = this.items.find((item) => item.id === id);
    if (!target) {
      return;
    }
    // Note 更新では DOM 再描画を発生させず、IME 変換状態とフォーカスを維持する。
    target.note = note;
  }

  deleteItem(id: string): void {
    if (!this.items.some((item) => item.id === id)) {
      return;
    }
    this.pushHistory();
    this.items = this.items.filter((item) => item.id !== id);
    this.renderCommittedOverlays();
    this.onChange(this.getItems());
  }

  clearAll(): void {
    if (this.items.length === 0) {
      return;
    }
    this.pushHistory();
    this.items = [];
    this.nextNumber = 1;
    this.renderCommittedOverlays();
    this.onChange(this.getItems());
  }

  syncOverlayViewBox(sheetViewBox: ViewBox): void {
    const vbAttr = `${sheetViewBox.x} ${sheetViewBox.y} ${sheetViewBox.width} ${sheetViewBox.height}`;
    for (const overlay of this.getOverlays()) {
      overlay.setAttribute('viewBox', vbAttr);
    }
    this.renderCommittedOverlays();
    this.clearDraftOverlays();
  }

  renderCommittedOverlays(): void {
    const { designViewBox } = this.getSheetLayout();
    const content = buildAnnotationOverlayInner(this.items, designViewBox);
    for (const overlay of this.getOverlays()) {
      const committed = getOverlayLayer(overlay, 'committed');
      if (committed) {
        committed.innerHTML = content;
      } else {
        overlay.innerHTML = content;
      }
    }
  }

  private clearDraftOverlays(): void {
    for (const overlay of this.getOverlays()) {
      const draft = getOverlayLayer(overlay, 'draft');
      if (draft) {
        draft.innerHTML = '';
      }
    }
    this.draftPathEls = [];
    this.draftBoxEls = [];
  }

  private initDraftStrokePath(penStyle: 'pen' | 'marker'): void {
    this.clearDraftOverlays();
    const { designViewBox } = this.getSheetLayout();
    const unit = getViewBoxUnit(designViewBox);
    const hex = ANNOTATION_COLORS[this.color].hex;
    const width = getStrokeRenderWidth(this.strokeWidth, penStyle, unit);

    for (const overlay of this.getOverlays()) {
      const draft = getOverlayLayer(overlay, 'draft');
      if (!draft) continue;
      const pathEl = document.createElementNS(SVG_NS, 'path');
      pathEl.setAttribute('fill', 'none');
      pathEl.setAttribute('stroke', hex);
      pathEl.setAttribute('stroke-width', width.toFixed(1));
      pathEl.setAttribute('stroke-linecap', 'round');
      pathEl.setAttribute('stroke-linejoin', 'round');
      if (penStyle === 'marker') {
        pathEl.setAttribute('stroke-opacity', '0.34');
      }
      draft.appendChild(pathEl);
      this.draftPathEls.push(pathEl);
    }
  }

  private updateDraftStrokePath(): void {
    const d = strokePointsToSvgPath(this.draftPoints);
    for (const pathEl of this.draftPathEls) {
      pathEl.setAttribute('d', d);
    }
  }

  private initDraftBox(): void {
    this.clearDraftOverlays();
    const { designViewBox } = this.getSheetLayout();
    const unit = getViewBoxUnit(designViewBox);
    const hex = ANNOTATION_COLORS[this.color].hex;

    for (const overlay of this.getOverlays()) {
      const draft = getOverlayLayer(overlay, 'draft');
      if (!draft) continue;
      const rectEl = document.createElementNS(SVG_NS, 'rect');
      rectEl.setAttribute('rx', (4 * unit).toFixed(1));
      rectEl.setAttribute('fill', hex);
      rectEl.setAttribute('fill-opacity', '0.14');
      rectEl.setAttribute('stroke', hex);
      rectEl.setAttribute('stroke-width', (3 * unit).toFixed(1));
      rectEl.setAttribute('stroke-dasharray', escapeXml(`${(8 * unit).toFixed(1)} ${(5 * unit).toFixed(1)}`));
      draft.appendChild(rectEl);
      this.draftBoxEls.push(rectEl);
    }
  }

  private updateDraftBox(): void {
    if (!this.draftBoxStart || !this.draftBoxCurrent) {
      return;
    }
    const x = Math.min(this.draftBoxStart.x, this.draftBoxCurrent.x);
    const y = Math.min(this.draftBoxStart.y, this.draftBoxCurrent.y);
    const w = Math.abs(this.draftBoxCurrent.x - this.draftBoxStart.x);
    const h = Math.abs(this.draftBoxCurrent.y - this.draftBoxStart.y);
    for (const rectEl of this.draftBoxEls) {
      rectEl.setAttribute('x', x.toFixed(1));
      rectEl.setAttribute('y', y.toFixed(1));
      rectEl.setAttribute('width', w.toFixed(1));
      rectEl.setAttribute('height', h.toFixed(1));
    }
  }

  private clientToViewBox(clientX: number, clientY: number): { x: number; y: number } | null {
    const overlay = this.getActiveOverlay();
    const boxEl = overlay.parentElement ?? overlay;
    const { sheetViewBox } = this.getSheetLayout();
    return clientPointToViewBox(clientX, clientY, boxEl.getBoundingClientRect(), sheetViewBox);
  }

  private detectOverlaps(bbox: BBox): {
    overlappingLayers: OverlappingLayerRef[];
    overlappingElements: string[];
  } {
    const { designViewBox } = this.getSheetLayout();
    // 完全に余白内だけのストロークはデザインレイヤーに重ならない
    if (!rectsIntersect(bbox, designViewBox)) {
      return { overlappingLayers: [], overlappingElements: [] };
    }

    const rootSvg = this.getActiveSourceSvg();
    if (!rootSvg) {
      return { overlappingLayers: [], overlappingElements: [] };
    }

    const layerMetaMap = new Map(this.getLayers().map((l) => [l.id, l]));
    const allGroups = Array.from(rootSvg.querySelectorAll('g'));
    const layerGroups = allGroups.filter(
      (g) =>
        g.getAttributeNS(INKSCAPE_NS, 'groupmode') === 'layer' ||
        g.getAttribute('inkscape:groupmode') === 'layer',
    ) as SVGGElement[];

    const overlappingLayers: OverlappingLayerRef[] = [];
    const seenLayers = new Set<string>();
    const overlappingElements: string[] = [];
    const seenElements = new Set<string>();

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
        const closestLayer = el.closest('g[inkscape\\:groupmode="layer"]');
        if (closestLayer && closestLayer !== layerEl) {
          continue;
        }
        const elBox = getElementBBoxInDesign(el, rootSvg, designViewBox);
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

  private eraseAlongSegment(ax: number, ay: number, bx: number, by: number): void {
    const { designViewBox } = this.getSheetLayout();
    const unit = getViewBoxUnit(designViewBox);
    const radius = 14 * unit;

    const remaining = this.items.filter((item) => {
      if (item.kind === 'stroke') {
        const widthExtra =
          getStrokeRenderWidth(item.strokeWidth, item.penStyle ?? 'pen', unit) * 0.5;
        return !doesEraserSegmentHitPoints(ax, ay, bx, by, item.points, radius + widthExtra);
      }
      if (item.kind === 'pin') {
        return !doesEraserSegmentHitPoints(ax, ay, bx, by, [[item.x, item.y, 1]], 16 * unit + radius * 0.4);
      }
      const segBox: BBox = {
        x: Math.min(ax, bx) - radius,
        y: Math.min(ay, by) - radius,
        width: Math.abs(bx - ax) + radius * 2,
        height: Math.abs(by - ay) + radius * 2,
      };
      return !rectsIntersect(segBox, item.bbox);
    });

    if (remaining.length !== this.items.length) {
      if (!this.eraserUndoPushed) {
        this.pushHistory();
        this.eraserUndoPushed = true;
      }
      this.eraserDidDelete = true;
      this.items = remaining;
      this.renderCommittedOverlays();
    }
  }

  private cancelDraft(): void {
    this.drawingPointerId = null;
    this.drawingTool = null;
    this.draftPoints = [];
    this.draftBoxStart = null;
    this.draftBoxCurrent = null;
    this.eraserLastPoint = null;
    this.eraserUndoPushed = false;
    this.eraserDidDelete = false;
    this.clearDraftOverlays();
  }

  private resolveDrawTool(e: PointerEvent): Exclude<AnnotationTool, 'view'> | null {
    // スタイラスの消しゴム側ボタン
    if (e.pointerType === 'pen' && (e.buttons & 32) !== 0) {
      return 'eraser';
    }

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

  private appendStrokePoint(pt: { x: number; y: number }, pressure: number, minDist = 0.8): void {
    const last = this.draftPoints[this.draftPoints.length - 1];
    if (!last || Math.hypot(pt.x - last[0], pt.y - last[1]) >= minDist) {
      this.draftPoints.push([pt.x, pt.y, Math.round(pressure * 100) / 100]);
    }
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
          // ignore capture failure
        }
        if (this.activeTouches.size >= 2) {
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
        try {
          this.stage.setPointerCapture(e.pointerId);
        } catch {
          // ignore capture failure
        }

        if (drawTool === 'pin') {
          const { designViewBox } = this.getSheetLayout();
          const unit = getViewBoxUnit(designViewBox);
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
          this.renderCommittedOverlays();
          this.onChange(this.getItems());
          return;
        }

        this.drawingPointerId = e.pointerId;
        this.drawingTool = drawTool;

        if (drawTool === 'eraser') {
          this.eraserLastPoint = pt;
          this.eraserUndoPushed = false;
          this.eraserDidDelete = false;
          this.eraseAlongSegment(pt.x, pt.y, pt.x, pt.y);
          return;
        }

        if (drawTool === 'pen' || drawTool === 'marker') {
          const pressure = e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5;
          this.draftPoints = [[pt.x, pt.y, Math.round(pressure * 100) / 100]];
          this.initDraftStrokePath(drawTool);
          this.updateDraftStrokePath();
        } else {
          this.draftBoxStart = pt;
          this.draftBoxCurrent = pt;
          this.initDraftBox();
          this.updateDraftBox();
        }
        return;
      }

      if (this.panPointerId === null) {
        this.panPointerId = e.pointerId;
        this.lastPanPoint = { x: e.clientX, y: e.clientY };
        try {
          this.stage.setPointerCapture(e.pointerId);
        } catch {
          // ignore capture failure
        }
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
        e.preventDefault();

        if (this.drawingTool === 'eraser') {
          const pt = this.clientToViewBox(e.clientX, e.clientY);
          if (!pt) return;
          const prev = this.eraserLastPoint ?? pt;
          this.eraseAlongSegment(prev.x, prev.y, pt.x, pt.y);
          this.eraserLastPoint = pt;
          return;
        }

        if (this.drawingTool === 'pen' || this.drawingTool === 'marker') {
          const samples =
            typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
          const events = samples.length > 0 ? samples : [e];
          for (const ev of events) {
            const pt = this.clientToViewBox(ev.clientX, ev.clientY);
            if (!pt) continue;
            const pressure = ev.pointerType === 'pen' ? ev.pressure || 0.5 : 0.5;
            this.appendStrokePoint(pt, pressure, 0.8);
          }
          this.updateDraftStrokePath();
        } else if (this.drawingTool === 'box') {
          const pt = this.clientToViewBox(e.clientX, e.clientY);
          if (!pt) return;
          this.draftBoxCurrent = pt;
          this.updateDraftBox();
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
        const { designViewBox } = this.getSheetLayout();
        const unit = getViewBoxUnit(designViewBox);

        if (tool === 'eraser') {
          const changed = this.eraserDidDelete;
          this.cancelDraft();
          if (changed) {
            this.onChange(this.getItems());
          }
          return;
        }

        if ((tool === 'pen' || tool === 'marker') && this.draftPoints.length > 0) {
          const pad = Math.max(4, getStrokeRenderWidth(this.strokeWidth, tool, unit) * 0.5);
          const bbox = computePointsBBox(this.draftPoints, pad);
          const overlaps = this.detectOverlaps(bbox);
          this.pushHistory();
          this.items.push({
            id: this.createAnnotationId(),
            number: this.nextNumber++,
            kind: 'stroke',
            penStyle: tool,
            showBadge: false,
            color: this.color,
            strokeWidth: this.strokeWidth,
            points: this.draftPoints,
            bbox,
            note: '',
            createdAt: new Date().toISOString(),
            ...overlaps,
          });
          this.renderCommittedOverlays();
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
            this.renderCommittedOverlays();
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

    for (const evtName of ['gesturestart', 'gesturechange', 'gestureend'] as const) {
      this.stage.addEventListener(
        evtName,
        (e) => {
          e.preventDefault();
        },
        { passive: false },
      );
    }

    this.stage.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });
  }
}

export function getAnnotationRegionSummary(item: AnnotationItem, designViewBox: ViewBox): string {
  const regions = classifyMarginRegions(item.bbox, designViewBox);
  if (item.overlappingLayers.length > 0 && regions.length > 0) {
    return `${item.overlappingLayers.map((l) => l.label).join(', ')} / ${regions.join('・')}`;
  }
  if (item.overlappingLayers.length > 0) {
    return item.overlappingLayers.map((l) => l.label).join(', ');
  }
  if (regions.length > 0) {
    return regions.join('・');
  }
  return 'なし';
}
