import type { ProofSheetLayout, ViewBox } from '../shared/types.ts';

export interface ViewportState {
  x: number;
  y: number;
  scale: number;
}

const MIN_SCALE = 0.08;
const MAX_SCALE = 12;

export class ViewportController {
  private state: ViewportState = { x: 0, y: 0, scale: 1 };
  private readonly artboards: HTMLElement[];
  private readonly onChange: (state: ViewportState) => void;

  constructor(artboards: HTMLElement[], onChange: (state: ViewportState) => void) {
    this.artboards = artboards;
    this.onChange = onChange;
  }

  getState(): ViewportState {
    return { ...this.state };
  }

  setSheetLayout(layout: ProofSheetLayout, designFrames: HTMLElement[]): void {
    const { sheetViewBox, designViewBox, margin } = layout;
    const sheetW = `${sheetViewBox.width}px`;
    const sheetH = `${sheetViewBox.height}px`;
    const headerFontSize = Math.max(12, Math.min(20, Math.round(margin * 0.14)));
    const headerTop = Math.max(10, margin - Math.max(24, Math.round(margin * 0.28)) - headerFontSize);

    for (const el of this.artboards) {
      el.style.width = sheetW;
      el.style.height = sheetH;

      const header = el.querySelector<HTMLElement>('.proof-header');
      if (header) {
        header.style.left = `${margin}px`;
        header.style.top = `${headerTop}px`;
        header.style.fontSize = `${headerFontSize}px`;
        header.style.display = margin >= 36 ? 'block' : 'none';
      }

      const crop = el.querySelector<HTMLElement>('.proof-crop-marks');
      if (crop) {
        crop.style.left = `${margin}px`;
        crop.style.top = `${margin}px`;
        crop.style.width = `${designViewBox.width}px`;
        crop.style.height = `${designViewBox.height}px`;
      }
    }

    for (const frame of designFrames) {
      frame.style.left = `${margin}px`;
      frame.style.top = `${margin}px`;
      frame.style.width = `${designViewBox.width}px`;
      frame.style.height = `${designViewBox.height}px`;
    }
  }

  apply(): void {
    const transform = `translate3d(${this.state.x}px, ${this.state.y}px, 0) scale(${this.state.scale})`;
    for (const el of this.artboards) {
      el.style.transform = transform;
    }
    this.onChange(this.getState());
  }

  fitToContainer(container: HTMLElement, box: ViewBox, padding = 28): void {
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || box.width <= 0 || box.height <= 0) {
      return;
    }
    const availW = Math.max(80, rect.width - padding * 2);
    const availH = Math.max(80, rect.height - padding * 2 - 54);
    const scale = Math.max(MIN_SCALE, Math.min(availW / box.width, availH / box.height, 2));
    const x = (rect.width - box.width * scale) / 2;
    const y = (rect.height - 54 - box.height * scale) / 2;
    this.state = { x, y, scale };
    this.apply();
  }

  reset100(container: HTMLElement, box: ViewBox): void {
    const rect = container.getBoundingClientRect();
    this.state = {
      x: (rect.width - box.width) / 2,
      y: (rect.height - box.height) / 2,
      scale: 1,
    };
    this.apply();
  }

  panBy(dx: number, dy: number): void {
    this.state = {
      ...this.state,
      x: this.state.x + dx,
      y: this.state.y + dy,
    };
    this.apply();
  }

  zoomAt(factor: number, clientX: number, clientY: number, container: HTMLElement): void {
    const rect = container.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;

    const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.state.scale * factor));
    const ratio = nextScale / this.state.scale;

    this.state = {
      scale: nextScale,
      x: localX - (localX - this.state.x) * ratio,
      y: localY - (localY - this.state.y) * ratio,
    };
    this.apply();
  }
}
