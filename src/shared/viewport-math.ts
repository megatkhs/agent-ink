import type { BBox, ViewBox } from './types.ts';

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * getScreenCTM() は親要素の CSS transform や visualViewport と組み合わさった際に
 * iPadOS Safari / Chromium で座標がズレることがあるため、getBoundingClientRect() から
 * 直接 viewBox 座標を算出する。
 */
export function clientPointToViewBox(
  clientX: number,
  clientY: number,
  overlayRect: RectLike,
  viewBox: ViewBox,
): { x: number; y: number } | null {
  if (overlayRect.width <= 0 || overlayRect.height <= 0 || viewBox.width <= 0 || viewBox.height <= 0) {
    return null;
  }
  const relX = (clientX - overlayRect.left) / overlayRect.width;
  const relY = (clientY - overlayRect.top) / overlayRect.height;
  return {
    x: round1(viewBox.x + relX * viewBox.width),
    y: round1(viewBox.y + relY * viewBox.height),
  };
}

export function elementRectToViewBoxBBox(
  elRect: RectLike,
  rootRect: RectLike,
  viewBox: ViewBox,
): BBox | null {
  if (
    rootRect.width <= 0 ||
    rootRect.height <= 0 ||
    viewBox.width <= 0 ||
    viewBox.height <= 0 ||
    (elRect.width <= 0 && elRect.height <= 0)
  ) {
    return null;
  }
  const scaleX = viewBox.width / rootRect.width;
  const scaleY = viewBox.height / rootRect.height;
  return {
    x: viewBox.x + (elRect.left - rootRect.left) * scaleX,
    y: viewBox.y + (elRect.top - rootRect.top) * scaleY,
    width: elRect.width * scaleX,
    height: elRect.height * scaleY,
  };
}

export function computeWheelZoomFactor(deltaY: number, ctrlKey: boolean): number {
  const clampedDelta = Math.max(-240, Math.min(240, deltaY));
  const sensitivity = ctrlKey ? 0.008 : 0.0022;
  const raw = Math.exp(-clampedDelta * sensitivity);
  return Math.max(0.75, Math.min(1.35, raw));
}
