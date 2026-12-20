export type CompareMode = 'single' | 'side' | 'slider';

/**
 * Before/After を同時にインライン DOM へマウントした際、
 * <defs> 内のグラデーション / フィルタ等の id が衝突するのを防ぐ。
 */
export function scopeSvgIds(svgText: string, prefix: string): string {
  const ids = new Set<string>();
  const idAttrPattern = /\bid=(["'])([^"']+)\1/g;
  for (const match of svgText.matchAll(idAttrPattern)) {
    ids.add(match[2]);
  }
  if (ids.size === 0) {
    return svgText;
  }

  let scoped = svgText.replace(/\bid=(["'])([^"']+)\1/g, (_full, quote: string, id: string) => {
    return `id=${quote}${prefix}-${id}${quote}`;
  });

  scoped = scoped.replace(/url\(#([^)\s]+)\)/g, (full, id: string) => {
    return ids.has(id) ? `url(#${prefix}-${id})` : full;
  });

  scoped = scoped.replace(/(\b(?:xlink:)?href=)(["'])#([^"']+)\2/g, (full, attr: string, quote: string, id: string) => {
    return ids.has(id) ? `${attr}${quote}#${prefix}-${id}${quote}` : full;
  });

  return scoped;
}

export function setSliderSplit(
  sliderContainer: HTMLElement,
  handle: HTMLElement,
  percent: number,
): number {
  const clamped = Math.max(0, Math.min(100, percent));
  const rounded = Math.round(clamped * 10) / 10;
  sliderContainer.style.setProperty('--split', `${rounded}%`);
  handle.setAttribute('aria-valuenow', String(Math.round(rounded)));
  return rounded;
}

export function bindSliderHandle(
  sliderContainer: HTMLElement,
  handle: HTMLElement,
  onSplitChange?: (percent: number) => void,
): void {
  let dragging = false;

  const updateFromClientX = (clientX: number) => {
    const rect = sliderContainer.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }
    const raw = ((clientX - rect.left) / rect.width) * 100;
    const rounded = setSliderSplit(sliderContainer, handle, raw);
    onSplitChange?.(rounded);
  };

  handle.addEventListener('pointerdown', (e) => {
    dragging = true;
    handle.setPointerCapture(e.pointerId);
    e.stopPropagation();
    e.preventDefault();
    updateFromClientX(e.clientX);
  });

  handle.addEventListener('pointermove', (e) => {
    if (!dragging) {
      return;
    }
    e.stopPropagation();
    e.preventDefault();
    updateFromClientX(e.clientX);
  });

  const endDrag = (e: PointerEvent) => {
    if (!dragging) {
      return;
    }
    dragging = false;
    if (handle.hasPointerCapture(e.pointerId)) {
      handle.releasePointerCapture(e.pointerId);
    }
    e.stopPropagation();
  };

  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);

  handle.addEventListener('keydown', (e) => {
    const current = Number.parseFloat(handle.getAttribute('aria-valuenow') ?? '50');
    if (e.key === 'ArrowLeft') {
      const next = setSliderSplit(sliderContainer, handle, current - 2);
      onSplitChange?.(next);
    } else if (e.key === 'ArrowRight') {
      const next = setSliderSplit(sliderContainer, handle, current + 2);
      onSplitChange?.(next);
    }
  });
}
