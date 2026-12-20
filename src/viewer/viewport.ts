import type { ViewBox } from '../shared/types.ts';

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

  setArtboardSize(viewBox: ViewBox): void {
    const w = `${viewBox.width}px`;
    const h = `${viewBox.height}px`;
    for (const el of this.artboards) {
      el.style.width = w;
      el.style.height = h;
    }
  }

  apply(): void {
    const transform = `translate3d(${this.state.x}px, ${this.state.y}px, 0) scale(${this.state.scale})`;
    for (const el of this.artboards) {
      el.style.transform = transform;
    }
    this.onChange(this.getState());
  }

  fitToContainer(container: HTMLElement, viewBox: ViewBox, padding = 48): void {
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || viewBox.width <= 0 || viewBox.height <= 0) {
      return;
    }
    const availW = Math.max(80, rect.width - padding * 2);
    const availH = Math.max(80, rect.height - padding * 2 - 44);
    const scale = Math.max(MIN_SCALE, Math.min(availW / viewBox.width, availH / viewBox.height, 2));
    const x = (rect.width - viewBox.width * scale) / 2;
    const y = (rect.height - 44 - viewBox.height * scale) / 2;
    this.state = { x, y, scale };
    this.apply();
  }

  reset100(container: HTMLElement, viewBox: ViewBox): void {
    const rect = container.getBoundingClientRect();
    this.state = {
      x: (rect.width - viewBox.width) / 2,
      y: (rect.height - viewBox.height) / 2,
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
