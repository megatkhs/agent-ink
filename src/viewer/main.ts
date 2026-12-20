import { computeProofSheetLayout } from '../shared/proof-sheet.ts';
import {
  ANNOTATION_COLORS,
  type AnnotationColorId,
  type AnnotationItem,
  type AnnotationPayload,
  type BackgroundMode,
  type DesignSourceResponse,
  type DesignSummary,
  type ExportAnnotationResponse,
  type FontsStatusResponse,
  type PaperTheme,
  type ProofSheetLayout,
} from '../shared/types.ts';
import {
  AnnotationController,
  type AnnotationTool,
  getAnnotationRegionSummary,
} from './annotation.ts';
import { bindSliderHandle, scopeSvgIds, setSliderSplit, type CompareMode } from './compare.ts';
import { ViewportController } from './viewport.ts';

const INKSCAPE_NS = 'http://www.inkscape.org/namespaces/inkscape';

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`DOM element #${id} not found`);
  }
  return el as T;
}

const el = {
  designSelect: byId<HTMLSelectElement>('design-select'),
  beforeSelect: byId<HTMLSelectElement>('before-select'),
  beforeWrap: byId('before-version-wrap'),
  liveStatus: byId('live-status'),
  liveText: byId('live-text'),
  stage: byId('stage'),
  stageEmpty: byId('stage-empty'),
  viewSingle: byId('view-single'),
  viewSide: byId('view-side'),
  viewSlider: byId('view-slider'),
  sideBeforeLabel: byId('side-before-label'),
  sliderBeforeLabel: byId('slider-before-label'),
  sliderHandle: byId('slider-handle'),
  svgSingleHost: byId('svg-single-host'),
  svgSideBeforeHost: byId('svg-side-before-host'),
  svgSideAfterHost: byId('svg-side-after-host'),
  svgSliderBeforeHost: byId('svg-slider-before-host'),
  svgSliderAfterHost: byId('svg-slider-after-host'),
  overlaySingle: document.getElementById('overlay-single') as unknown as SVGSVGElement,
  overlaySide: document.getElementById('overlay-side') as unknown as SVGSVGElement,
  overlaySlider: document.getElementById('overlay-slider') as unknown as SVGSVGElement,
  highlightSingle: byId('highlight-single'),
  drawerLayers: byId('drawer-layers'),
  drawerAnnotations: byId('drawer-annotations'),
  btnToggleLayers: byId('btn-toggle-layers'),
  btnToggleAnnotations: byId('btn-toggle-annotations'),
  btnLayersShowAll: byId('btn-layers-show-all'),
  btnSnapshot: byId('btn-snapshot'),
  btnFit: byId('btn-fit'),
  btnQuickExport: byId<HTMLButtonElement>('btn-quick-export'),
  zoomReadout: byId('zoom-readout'),
  designMeta: byId('design-meta'),
  fontStatus: byId('font-status'),
  layerList: byId('layer-list'),
  layerWarnings: byId('layer-warnings'),
  annotationList: byId('annotation-list'),
  annotationCountBadge: byId('annotation-count-badge'),
  summaryNote: byId<HTMLTextAreaElement>('summary-note'),
  btnPencilOnly: byId('btn-pencil-only'),
  btnUndo: byId<HTMLButtonElement>('btn-undo'),
  btnRedo: byId<HTMLButtonElement>('btn-redo'),
  btnToolbarClear: byId('btn-toolbar-clear'),
  btnClearAnnotations: byId('btn-clear-annotations'),
  btnExport: byId<HTMLButtonElement>('btn-export'),
  exportResult: byId('export-result'),
  exportPaths: byId('export-paths'),
  btnCopyMd: byId('btn-copy-md'),
  linkDownloadPng: byId<HTMLAnchorElement>('link-download-png'),
  linkDownloadJson: byId<HTMLAnchorElement>('link-download-json'),
  linkDownloadMd: byId<HTMLAnchorElement>('link-download-md'),
  exportPreviewImg: byId<HTMLImageElement>('export-preview-img'),
  toast: byId('toast'),
};

const defaultVb = { x: 0, y: 0, width: 960, height: 540 };
const state = {
  designs: [] as DesignSummary[],
  currentDesignId: null as string | null,
  currentSource: null as DesignSourceResponse | null,
  sheetLayout: computeProofSheetLayout(defaultVb) as ProofSheetLayout,
  beforeVersion: '' as string,
  beforeSource: null as DesignSourceResponse | null,
  compareMode: 'single' as CompareMode,
  paperTheme: 'white' as PaperTheme,
  background: 'dark' as BackgroundMode,
  visibilityOverrides: {} as Record<string, boolean>,
  highlightedLayerId: null as string | null,
  fontsStatus: null as FontsStatusResponse | null,
  syncingFonts: false,
  lastExportMarkdown: '',
};

let toastTimer: number | null = null;
function showToast(message: string, durationMs = 2600): void {
  el.toast.textContent = message;
  el.toast.classList.remove('hidden');
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    el.toast.classList.add('hidden');
    toastTimer = null;
  }, durationMs);
}

const artboards = Array.from(document.querySelectorAll<HTMLElement>('.artboard'));
const proofSheets = Array.from(document.querySelectorAll<HTMLElement>('.proof-sheet'));
const designFrames = Array.from(document.querySelectorAll<HTMLElement>('.design-frame'));

const viewport = new ViewportController(artboards, (vp) => {
  el.zoomReadout.textContent = `${Math.round(vp.scale * 100)}%`;
});

function getActiveContainer(clientX?: number, clientY?: number): HTMLElement {
  if (state.compareMode === 'side') {
    const beforePane = el.viewSide.querySelector<HTMLElement>('[data-viewport-target="side-before"]');
    const afterPane = el.viewSide.querySelector<HTMLElement>('[data-viewport-target="side-after"]');
    if (clientX !== undefined && beforePane && afterPane) {
      const beforeRect = beforePane.getBoundingClientRect();
      if (clientX >= beforeRect.left && clientX <= beforeRect.right) {
        if (clientY === undefined || (clientY >= beforeRect.top && clientY <= beforeRect.bottom)) {
          return beforePane;
        }
      }
    }
    return afterPane ?? beforePane ?? el.stage;
  }
  if (state.compareMode === 'slider') {
    return el.viewSlider.querySelector<HTMLElement>('[data-viewport-target="slider"]') ?? el.stage;
  }
  return el.viewSingle.querySelector<HTMLElement>('[data-viewport-target="single"]') ?? el.stage;
}

function getActiveOverlay(): SVGSVGElement {
  if (state.compareMode === 'side') {
    return el.overlaySide;
  }
  if (state.compareMode === 'slider') {
    return el.overlaySlider;
  }
  return el.overlaySingle;
}

function getActiveSourceSvg(): SVGSVGElement | null {
  if (state.compareMode === 'side') {
    return el.svgSideAfterHost.querySelector('svg');
  }
  if (state.compareMode === 'slider') {
    return el.svgSliderAfterHost.querySelector('svg');
  }
  return el.svgSingleHost.querySelector('svg');
}

const annotationCtrl = new AnnotationController({
  stage: el.stage,
  viewport,
  getOverlays: () => [el.overlaySingle, el.overlaySide, el.overlaySlider],
  getActiveOverlay,
  getActiveContainer,
  getActiveSourceSvg,
  getSheetLayout: () => state.sheetLayout,
  getLayers: () => state.currentSource?.inspect.layers ?? [],
  onChange: (items) => {
    renderAnnotationList(items);
    el.btnUndo.disabled = !annotationCtrl.canUndo();
    el.btnRedo.disabled = !annotationCtrl.canRedo();
  },
});

function setPaperTheme(theme: PaperTheme): void {
  state.paperTheme = theme;
  for (const sheet of proofSheets) {
    sheet.classList.remove('paper-white', 'paper-cream', 'paper-dark');
    sheet.classList.add(`paper-${theme}`);
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-paper]')) {
    btn.classList.toggle('active', btn.dataset.paper === theme);
  }
}

function setBackground(mode: BackgroundMode): void {
  state.background = mode;
  for (const frame of designFrames) {
    frame.classList.remove('design-bg-checker', 'design-bg-white', 'design-bg-cream', 'design-bg-dark');
    frame.classList.add(`design-bg-${mode}`);
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-bg]')) {
    btn.classList.toggle('active', btn.dataset.bg === mode);
  }
}

function setCompareMode(mode: CompareMode): void {
  state.compareMode = mode;
  el.viewSingle.classList.toggle('hidden', mode !== 'single');
  el.viewSide.classList.toggle('hidden', mode !== 'side');
  el.viewSlider.classList.toggle('hidden', mode !== 'slider');
  el.beforeWrap.classList.toggle('hidden', mode === 'single');
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-compare]')) {
    btn.classList.toggle('active', btn.dataset.compare === mode);
  }
  if (state.currentSource) {
    viewport.fitToContainer(getActiveContainer(), state.sheetLayout.sheetViewBox);
  }
}

function setActiveTool(tool: AnnotationTool): void {
  annotationCtrl.setTool(tool);
  el.stage.classList.remove(
    'tool-pen',
    'tool-marker',
    'tool-eraser',
    'tool-view',
    'tool-box',
    'tool-pin',
  );
  el.stage.classList.add(`tool-${tool}`);
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  }
}

function updateProofHeaders(): void {
  const source = state.currentSource;
  if (!source) {
    return;
  }
  const vb = source.inspect.viewBox;
  const text = `agent-ink proof · ${source.id} · ${Math.round(vb.width)}×${Math.round(vb.height)}`;
  for (const header of document.querySelectorAll<HTMLElement>('.proof-header')) {
    header.textContent = text;
  }
}

function updateHighlightBox(): void {
  const layerId = state.highlightedLayerId;
  if (!layerId || !state.currentSource || state.compareMode !== 'single') {
    el.highlightSingle.classList.add('hidden');
    return;
  }
  const svg = el.svgSingleHost.querySelector('svg');
  if (!svg) {
    el.highlightSingle.classList.add('hidden');
    return;
  }
  const layerEl = svg.querySelector<SVGGraphicsElement>(`#${CSS.escape(layerId)}`);
  if (!layerEl) {
    el.highlightSingle.classList.add('hidden');
    return;
  }
  try {
    const parent = el.highlightSingle.parentElement;
    if (!parent) {
      el.highlightSingle.classList.add('hidden');
      return;
    }
    const bbox = layerEl.getBBox();
    const vb = state.currentSource.inspect.viewBox;
    const scaleX = parent.clientWidth / vb.width;
    const scaleY = parent.clientHeight / vb.height;
    el.highlightSingle.style.left = `${(bbox.x - vb.x) * scaleX}px`;
    el.highlightSingle.style.top = `${(bbox.y - vb.y) * scaleY}px`;
    el.highlightSingle.style.width = `${Math.max(4, bbox.width * scaleX)}px`;
    el.highlightSingle.style.height = `${Math.max(4, bbox.height * scaleY)}px`;
    el.highlightSingle.classList.remove('hidden');
  } catch {
    el.highlightSingle.classList.add('hidden');
  }
}

function mountAfterSvgs(svgText: string): void {
  el.svgSingleHost.innerHTML = svgText;
  el.svgSideAfterHost.innerHTML = scopeSvgIds(svgText, 'sa');
  el.svgSliderAfterHost.innerHTML = scopeSvgIds(svgText, 'sla');

  for (const [host, prefix] of [
    [el.svgSideAfterHost, 'sa-'],
    [el.svgSliderAfterHost, 'sla-'],
  ] as const) {
    const svg = host.querySelector('svg');
    if (!svg) continue;
    for (const node of Array.from(svg.querySelectorAll('[id]'))) {
      const id = node.getAttribute('id');
      if (id?.startsWith(prefix)) {
        node.setAttribute('data-orig-id', id.slice(prefix.length));
      }
    }
  }
  applyLayerVisualStateScoped();
}

function applyLayerVisualStateScoped(): void {
  const hosts = [el.svgSingleHost, el.svgSideAfterHost, el.svgSliderAfterHost];
  for (const host of hosts) {
    const svg = host.querySelector('svg');
    if (!svg) {
      continue;
    }
    for (const g of Array.from(svg.querySelectorAll('g'))) {
      const isLayer =
        g.getAttributeNS(INKSCAPE_NS, 'groupmode') === 'layer' ||
        g.getAttribute('inkscape:groupmode') === 'layer';
      if (!isLayer) {
        continue;
      }
      const id = g.getAttribute('data-orig-id') ?? g.getAttribute('id') ?? '';
      if (Object.hasOwn(state.visibilityOverrides, id)) {
        g.style.display = state.visibilityOverrides[id] ? 'inline' : 'none';
      }
      const dimmed = state.highlightedLayerId !== null && state.highlightedLayerId !== id;
      g.classList.toggle('svg-layer-dimmed', dimmed);
    }
  }
  updateHighlightBox();
}

function mountBeforeSvgs(svgText: string, label: string): void {
  el.svgSideBeforeHost.innerHTML = scopeSvgIds(svgText, 'sb');
  el.svgSliderBeforeHost.innerHTML = scopeSvgIds(svgText, 'slb');
  el.sideBeforeLabel.textContent = `Before (${label})`;
  el.sliderBeforeLabel.textContent = `Before (${label})`;
}

function renderLayerList(): void {
  const source = state.currentSource;
  if (!source) {
    el.layerList.innerHTML = '';
    el.designMeta.textContent = '';
    return;
  }

  const vb = source.inspect.viewBox;
  el.designMeta.innerHTML = [
    `<div>正本: <code>${source.sourcePath}</code></div>`,
    `<div>viewBox: <code>${vb.x} ${vb.y} ${vb.width} ${vb.height}</code> / レイヤー: ${source.inspect.layers.length}</div>`,
  ].join('');

  el.layerList.innerHTML = '';
  for (const layer of source.inspect.layers) {
    const visible = state.visibilityOverrides[layer.id] ?? layer.visible;
    const li = document.createElement('li');
    li.className = 'layer-row';
    if (!visible) li.classList.add('is-hidden');
    if (state.highlightedLayerId === layer.id) li.classList.add('highlighted');
    li.style.paddingLeft = `${9 + layer.depth * 14}px`;

    const eyeBtn = document.createElement('button');
    eyeBtn.className = 'layer-eye-btn';
    eyeBtn.textContent = visible ? '👁' : '🚫';
    eyeBtn.title = visible ? 'レイヤーを非表示にする' : 'レイヤーを表示する';
    eyeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.visibilityOverrides[layer.id] = !visible;
      applyLayerVisualStateScoped();
      renderLayerList();
    });

    const info = document.createElement('div');
    info.className = 'layer-info';
    const labelEl = document.createElement('div');
    labelEl.className = 'layer-label';
    labelEl.textContent = layer.label;
    const subEl = document.createElement('div');
    subEl.className = 'layer-sub';
    subEl.textContent = `${layer.id} · ${layer.elementCount} 要素`;
    info.append(labelEl, subEl);

    const soloBtn = document.createElement('button');
    soloBtn.className = 'layer-solo-btn';
    soloBtn.textContent = 'Solo';
    soloBtn.title = 'このレイヤーのみ表示';
    soloBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const onlyThisVisible = source.inspect.layers.every((l) => {
        const v = state.visibilityOverrides[l.id] ?? l.visible;
        return l.id === layer.id ? v : !v;
      });
      if (onlyThisVisible) {
        state.visibilityOverrides = {};
      } else {
        for (const l of source.inspect.layers) {
          state.visibilityOverrides[l.id] = l.id === layer.id;
        }
      }
      applyLayerVisualStateScoped();
      renderLayerList();
    });

    li.addEventListener('click', () => {
      state.highlightedLayerId = state.highlightedLayerId === layer.id ? null : layer.id;
      applyLayerVisualStateScoped();
      renderLayerList();
    });

    li.append(eyeBtn, info, soloBtn);
    el.layerList.appendChild(li);
  }

  if (source.inspect.warnings.length > 0) {
    el.layerWarnings.classList.remove('hidden');
    el.layerWarnings.innerHTML = source.inspect.warnings.map((w) => `<div>⚠ ${w}</div>`).join('');
  } else {
    el.layerWarnings.classList.add('hidden');
    el.layerWarnings.textContent = '';
  }
}

function renderAnnotationList(items: AnnotationItem[]): void {
  el.annotationCountBadge.textContent = String(items.length);
  el.annotationList.innerHTML = '';

  if (items.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'annotation-empty';
    empty.textContent =
      'デザインの上にも余白にも、赤ペンでそのまま手書きできます。書き終えたら「AI に渡す」を押してください。';
    el.annotationList.appendChild(empty);
    return;
  }

  const designVb = state.sheetLayout.designViewBox;
  for (const item of items) {
    const meta = ANNOTATION_COLORS[item.color] ?? ANNOTATION_COLORS.red;
    const li = document.createElement('li');
    li.className = 'ann-card';

    const head = document.createElement('div');
    head.className = 'ann-head';

    const badge = document.createElement('div');
    badge.className = 'ann-badge';
    const num = document.createElement('span');
    num.className = 'ann-num';
    num.style.background = meta.hex;
    num.textContent = String(item.number);
    const kindText =
      item.kind === 'stroke'
        ? item.penStyle === 'marker'
          ? 'マーカー'
          : '赤ペン'
        : item.kind === 'box'
          ? '枠囲み'
          : 'ピン';
    const label = document.createElement('span');
    label.textContent = `${meta.label}・${kindText}`;
    badge.append(num, label);

    const delBtn = document.createElement('button');
    delBtn.className = 'ann-delete-btn';
    delBtn.textContent = '削除';
    delBtn.addEventListener('click', () => {
      annotationCtrl.deleteItem(item.id);
    });
    head.append(badge, delBtn);

    const info = document.createElement('div');
    info.className = 'ann-meta';
    const summaryStr = getAnnotationRegionSummary(item, designVb);
    info.innerHTML = `<div>位置: ${summaryStr}</div>`;

    li.append(head, info);

    if (item.kind !== 'stroke' || item.note.trim().length > 0) {
      const textarea = document.createElement('textarea');
      textarea.className = 'ann-note-input';
      textarea.rows = 2;
      textarea.placeholder = '補足メモ（任意）';
      textarea.value = item.note;
      textarea.addEventListener('input', () => {
        annotationCtrl.updateNote(item.id, textarea.value);
      });
      textarea.addEventListener('compositionend', () => {
        annotationCtrl.updateNote(item.id, textarea.value);
      });
      li.appendChild(textarea);
    }

    el.annotationList.appendChild(li);
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const err = (await res.json()) as { error?: string };
      if (err.error) msg = err.error;
    } catch {
      // ignore parse error
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

async function loadBeforeVersion(designId: string, version: string): Promise<void> {
  if (!version) {
    if (state.currentSource) {
      mountBeforeSvgs(state.currentSource.svgText, '現行');
    }
    return;
  }
  const source = await fetchJson<DesignSourceResponse>(
    `/api/designs/${encodeURIComponent(designId)}/source?version=${encodeURIComponent(version)}`,
  );
  state.beforeSource = source;
  state.beforeVersion = version;
  const label = version.replace(/\.svg$/i, '');
  mountBeforeSvgs(source.svgText, label);
}

function populateBeforeSelect(design: DesignSummary): void {
  el.beforeSelect.innerHTML = '';
  if (design.history.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(履歴なし — 現行表示)';
    el.beforeSelect.appendChild(opt);
    state.beforeVersion = '';
    return;
  }
  for (const v of design.history) {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = v.label;
    el.beforeSelect.appendChild(opt);
  }
  if (!state.beforeVersion || !design.history.some((v) => v.id === state.beforeVersion)) {
    state.beforeVersion = design.history[0].id;
  }
  el.beforeSelect.value = state.beforeVersion;
}

async function loadDesign(designId: string, options: { preserveView?: boolean } = {}): Promise<void> {
  const source = await fetchJson<DesignSourceResponse>(
    `/api/designs/${encodeURIComponent(designId)}/source`,
  );
  const designSummary = state.designs.find((d) => d.id === designId);

  state.currentDesignId = designId;
  state.currentSource = source;
  state.sheetLayout = computeProofSheetLayout(source.inspect.viewBox);
  el.stageEmpty.classList.add('hidden');

  if (!options.preserveView) {
    state.visibilityOverrides = {};
    state.highlightedLayerId = null;
    if (designSummary) {
      setBackground(designSummary.defaultBackground);
    }
  }

  viewport.setSheetLayout(state.sheetLayout, designFrames);
  updateProofHeaders();
  mountAfterSvgs(source.svgText);
  annotationCtrl.syncOverlayViewBox(state.sheetLayout.sheetViewBox);

  if (designSummary) {
    populateBeforeSelect(designSummary);
    if (state.beforeVersion) {
      await loadBeforeVersion(designId, state.beforeVersion);
    } else {
      mountBeforeSvgs(source.svgText, '現行');
    }
  } else {
    mountBeforeSvgs(source.svgText, '現行');
  }

  renderLayerList();
  renderFontsStatus();

  if (!options.preserveView) {
    viewport.fitToContainer(getActiveContainer(), state.sheetLayout.sheetViewBox);
    try {
      const latest = await fetchJson<{ annotation: AnnotationPayload | null }>(
        `/api/designs/${encodeURIComponent(designId)}/annotations`,
      );
      if (latest.annotation) {
        if (latest.annotation.paperTheme) {
          setPaperTheme(latest.annotation.paperTheme);
        }
        annotationCtrl.setItems(latest.annotation.annotations ?? []);
        el.summaryNote.value = latest.annotation.summaryNote ?? '';
      } else {
        annotationCtrl.setItems([]);
        el.summaryNote.value = '';
      }
    } catch {
      annotationCtrl.setItems([]);
    }
  }
}

async function refreshDesignList(selectId?: string): Promise<void> {
  const data = await fetchJson<{ designs: DesignSummary[] }>('/api/designs');
  state.designs = data.designs;
  el.designSelect.innerHTML = '';

  if (data.designs.length === 0) {
    el.stageEmpty.textContent = 'designs/ に SVG デザインがありません。';
    el.stageEmpty.classList.remove('hidden');
    return;
  }

  for (const d of data.designs) {
    const opt = document.createElement('option');
    opt.value = d.id;
    opt.textContent = `${d.title} (${d.layerCount} layers)`;
    el.designSelect.appendChild(opt);
  }

  const nextId =
    selectId && data.designs.some((d) => d.id === selectId)
      ? selectId
      : state.currentDesignId && data.designs.some((d) => d.id === state.currentDesignId)
        ? state.currentDesignId
        : data.designs[0].id;
  el.designSelect.value = nextId;
  await loadDesign(nextId, { preserveView: nextId === state.currentDesignId });
}

function reloadFontsStylesheet(): void {
  const link = document.getElementById('agent-ink-fonts-css') as HTMLLinkElement | null;
  if (link) {
    link.href = `/api/fonts.css?t=${Date.now()}`;
  }
  if ('fonts' in document) {
    void document.fonts.ready.then(() => {
      updateHighlightBox();
    });
  }
}

function renderFontsStatus(): void {
  const status = state.fontsStatus;
  el.fontStatus.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'font-status-head';
  const missingCount = status?.missing.length ?? 0;
  const cachedCount = status?.cached.length ?? 0;
  const title = document.createElement('span');
  title.textContent =
    missingCount > 0 ? `フォント (未取得 ${missingCount})` : `フォント (${cachedCount} cached)`;

  const syncBtn = document.createElement('button');
  syncBtn.className = 'btn btn-xs';
  syncBtn.textContent = state.syncingFonts ? '同期中...' : 'Google Fonts 同期';
  syncBtn.disabled = state.syncingFonts;
  syncBtn.addEventListener('click', () => {
    void handleSyncFonts();
  });
  head.append(title, syncBtn);
  el.fontStatus.appendChild(head);

  if (!status || (status.declared.length === 0 && status.cached.length === 0)) {
    const empty = document.createElement('div');
    empty.style.color = 'var(--text-muted)';
    empty.textContent = '宣言フォントなし';
    el.fontStatus.appendChild(empty);
    return;
  }

  const currentDesign = state.designs.find((d) => d.id === state.currentDesignId);
  const designFamilySet = new Set(
    (currentDesign?.fonts ?? []).map((f) => f.family.trim().toLowerCase()),
  );
  const missingFamilySet = new Set(status.missing.map((m) => m.family.trim().toLowerCase()));
  const cachedFamilySet = new Set(status.cached.map((c) => c.family.trim().toLowerCase()));

  const items =
    status.declared.length > 0
      ? status.declared.map((d) => ({ family: d.family, weights: d.weights }))
      : status.cached.map((c) => ({ family: c.family, weights: [c.weight] }));

  items.sort((a, b) => {
    const aCur = designFamilySet.has(a.family.toLowerCase()) ? 0 : 1;
    const bCur = designFamilySet.has(b.family.toLowerCase()) ? 0 : 1;
    return aCur - bCur || a.family.localeCompare(b.family);
  });

  const chips = document.createElement('div');
  chips.className = 'font-chips';
  for (const item of items) {
    const key = item.family.toLowerCase();
    const chip = document.createElement('span');
    chip.className = 'font-chip';
    if (missingFamilySet.has(key)) {
      chip.classList.add('missing');
      chip.title = '未取得 — 「Google Fonts 同期」でローカル TTF を取得';
    } else if (cachedFamilySet.has(key)) {
      chip.classList.add('cached');
      chip.title = 'ローカル TTF キャッシュ済み（resvg / ブラウザ共通）';
    }
    chip.textContent = `${item.family} (${item.weights.join('/')})`;
    chips.appendChild(chip);
  }
  el.fontStatus.appendChild(chips);
}

async function refreshFontsStatus(): Promise<void> {
  try {
    state.fontsStatus = await fetchJson<FontsStatusResponse>('/api/fonts');
    renderFontsStatus();
  } catch {
    // ignore fonts status fetch failure
  }
}

async function handleSyncFonts(): Promise<void> {
  state.syncingFonts = true;
  renderFontsStatus();
  try {
    const res = await fetchJson<{
      downloaded: Array<{ family: string; weight: number }>;
      skipped: number;
      status: FontsStatusResponse;
    }>('/api/fonts/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    state.fontsStatus = res.status;
    reloadFontsStylesheet();
    showToast(`フォント同期完了: 新規 ${res.downloaded.length} 件 / キャッシュ利用 ${res.skipped} 件`);
  } catch (error) {
    showToast(`フォント同期エラー: ${error instanceof Error ? error.message : String(error)}`, 4000);
  } finally {
    state.syncingFonts = false;
    renderFontsStatus();
  }
}

function connectLiveReload(): void {
  const es = new EventSource('/api/events');
  es.onopen = () => {
    el.liveStatus.classList.remove('disconnected');
    el.liveStatus.classList.add('connected');
    el.liveText.textContent = 'Live';
  };
  es.onerror = () => {
    el.liveStatus.classList.remove('connected');
    el.liveStatus.classList.add('disconnected');
    el.liveText.textContent = '再接続中';
  };
  es.addEventListener('design-updated', async (evt) => {
    try {
      const payload = JSON.parse((evt as MessageEvent).data) as {
        filename: string;
        designId: string | null;
      };
      await refreshDesignList(state.currentDesignId ?? undefined);
      await refreshFontsStatus();
      showToast(`SVG 更新を反映しました (${payload.filename})`);
    } catch {
      // ignore reload error
    }
  });
  es.addEventListener('fonts-updated', async (evt) => {
    try {
      const payload = JSON.parse((evt as MessageEvent).data) as { filename: string };
      reloadFontsStylesheet();
      await refreshFontsStatus();
      showToast(`フォント更新を反映しました (${payload.filename})`);
    } catch {
      // ignore font reload error
    }
  });
}

async function handleExport(): Promise<void> {
  if (!state.currentDesignId || !state.currentSource) {
    return;
  }
  el.btnExport.disabled = true;
  el.btnQuickExport.disabled = true;
  el.btnExport.textContent = '書き出し中...';
  el.btnQuickExport.textContent = '書き出し中...';
  try {
    const payload: AnnotationPayload = {
      schemaVersion: 1,
      designId: state.currentDesignId,
      sourcePath: state.currentSource.sourcePath,
      exportedAt: new Date().toISOString(),
      background: state.background,
      paperTheme: state.paperTheme,
      proofMargin: state.sheetLayout.margin,
      viewBox: state.currentSource.inspect.viewBox,
      layers: state.currentSource.inspect.layers,
      annotations: annotationCtrl.getItems(),
      summaryNote: el.summaryNote.value,
      visibilityOverrides:
        Object.keys(state.visibilityOverrides).length > 0 ? { ...state.visibilityOverrides } : undefined,
    };

    const res = await fetchJson<ExportAnnotationResponse>(
      `/api/designs/${encodeURIComponent(state.currentDesignId)}/annotations/export`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );

    state.lastExportMarkdown = res.markdown;
    el.exportResult.classList.remove('hidden');
    el.exportPaths.innerHTML = [
      `<div>PNG: <code>${res.pngPath}</code></div>`,
      `<div>JSON: <code>${res.jsonPath}</code></div>`,
      `<div>MD: <code>${res.mdPath}</code></div>`,
    ].join('');
    el.linkDownloadPng.href = res.latestPngUrl;
    el.linkDownloadPng.download = `${state.currentDesignId}-proof.png`;
    el.linkDownloadJson.href = res.latestJsonUrl;
    el.linkDownloadJson.download = `${state.currentDesignId}-annotation.json`;
    el.linkDownloadMd.href = res.latestMdUrl;
    el.linkDownloadMd.download = `${state.currentDesignId}-annotation.md`;
    el.exportPreviewImg.src = res.latestPngUrl;
    showToast(`校正紙を保存しました → ${res.pngPath}（「詳細」から確認・コピー可）`, 4200);
  } catch (error) {
    showToast(`書き出しエラー: ${error instanceof Error ? error.message : String(error)}`, 4000);
  } finally {
    el.btnExport.disabled = false;
    el.btnQuickExport.disabled = false;
    el.btnExport.textContent = '校正紙 PNG & JSON/MD を書き出し';
    el.btnQuickExport.textContent = 'AI に渡す';
  }
}

async function handleSnapshot(): Promise<void> {
  if (!state.currentDesignId) {
    return;
  }
  const label = window.prompt('退避スナップショット名（空欄なら日時で自動命名）:', '');
  if (label === null) {
    return;
  }
  try {
    const res = await fetchJson<{ version: { id: string; label: string; relativePath: string } }>(
      `/api/designs/${encodeURIComponent(state.currentDesignId)}/snapshot`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: label.trim() || undefined }),
      },
    );
    await refreshDesignList(state.currentDesignId);
    showToast(`スナップショットを保存しました: ${res.version.id}`);
  } catch (error) {
    showToast(`保存エラー: ${error instanceof Error ? error.message : String(error)}`, 3500);
  }
}

function handleClearAll(): void {
  if (annotationCtrl.getItems().length === 0) return;
  if (window.confirm('校正紙の赤入れをすべて消去しますか？')) {
    annotationCtrl.clearAll();
  }
}

function bindUI(): void {
  el.btnToggleLayers.addEventListener('click', () => {
    el.drawerLayers.classList.toggle('collapsed');
  });
  el.btnToggleAnnotations.addEventListener('click', () => {
    el.drawerAnnotations.classList.toggle('collapsed');
  });

  el.designSelect.addEventListener('change', async () => {
    await loadDesign(el.designSelect.value, { preserveView: false });
  });

  el.beforeSelect.addEventListener('change', async () => {
    if (state.currentDesignId) {
      await loadBeforeVersion(state.currentDesignId, el.beforeSelect.value);
    }
  });

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-compare]')) {
    btn.addEventListener('click', () => {
      setCompareMode((btn.dataset.compare ?? 'single') as CompareMode);
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-paper]')) {
    btn.addEventListener('click', () => {
      setPaperTheme((btn.dataset.paper ?? 'white') as PaperTheme);
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-bg]')) {
    btn.addEventListener('click', () => {
      setBackground((btn.dataset.bg ?? 'dark') as BackgroundMode);
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
    btn.addEventListener('click', () => {
      setActiveTool((btn.dataset.tool ?? 'pen') as AnnotationTool);
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-color]')) {
    btn.addEventListener('click', () => {
      const color = (btn.dataset.color ?? 'red') as AnnotationColorId;
      annotationCtrl.setColor(color);
      for (const b of document.querySelectorAll<HTMLButtonElement>('[data-color]')) {
        b.classList.toggle('active', b === btn);
      }
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-width]')) {
    btn.addEventListener('click', () => {
      const width = Number.parseFloat(btn.dataset.width ?? '4');
      annotationCtrl.setStrokeWidth(width);
      for (const b of document.querySelectorAll<HTMLButtonElement>('[data-width]')) {
        b.classList.toggle('active', b === btn);
      }
    });
  }

  el.btnPencilOnly.addEventListener('click', () => {
    const next = !el.btnPencilOnly.classList.contains('active');
    el.btnPencilOnly.classList.toggle('active', next);
    annotationCtrl.setPencilOnly(next);
    showToast(next ? 'Pencil 専用 ON（指は移動・ピンチズーム）' : '指でも赤ペンで書き込めます');
  });

  el.btnUndo.addEventListener('click', () => annotationCtrl.undo());
  el.btnRedo.addEventListener('click', () => annotationCtrl.redo());
  el.btnToolbarClear.addEventListener('click', handleClearAll);
  el.btnClearAnnotations.addEventListener('click', handleClearAll);

  el.btnLayersShowAll.addEventListener('click', () => {
    state.visibilityOverrides = {};
    state.highlightedLayerId = null;
    applyLayerVisualStateScoped();
    renderLayerList();
  });

  el.btnFit.addEventListener('click', () => {
    if (state.currentSource) {
      viewport.fitToContainer(getActiveContainer(), state.sheetLayout.sheetViewBox);
    }
  });

  el.btnSnapshot.addEventListener('click', handleSnapshot);
  el.btnExport.addEventListener('click', handleExport);
  el.btnQuickExport.addEventListener('click', handleExport);

  el.btnCopyMd.addEventListener('click', async () => {
    if (!state.lastExportMarkdown) return;
    try {
      await navigator.clipboard.writeText(state.lastExportMarkdown);
      showToast('Markdown をクリップボードにコピーしました');
    } catch {
      showToast('クリップボードへのコピーに失敗しました');
    }
  });

  bindSliderHandle(el.viewSlider, el.sliderHandle);

  window.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) {
      return;
    }
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
      return;
    }
    if (e.code === 'Space') {
      annotationCtrl.setSpacePanning(true);
      e.preventDefault();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) {
        annotationCtrl.redo();
      } else {
        annotationCtrl.undo();
      }
      return;
    }
    switch (e.key.toLowerCase()) {
      case 'p':
        setActiveTool('pen');
        break;
      case 'h':
        setActiveTool('marker');
        break;
      case 'e':
        setActiveTool('eraser');
        break;
      case 'v':
        setActiveTool('view');
        break;
      case 'b':
        setActiveTool('box');
        break;
      case 'm':
        setActiveTool('pin');
        break;
      case '0':
        if (state.currentSource) {
          viewport.fitToContainer(getActiveContainer(), state.sheetLayout.sheetViewBox);
        }
        break;
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      annotationCtrl.setSpacePanning(false);
    }
  });
}

async function init(): Promise<void> {
  bindUI();
  renderAnnotationList([]);
  const params = new URLSearchParams(window.location.search);
  const queryDesign = params.get('design') ?? undefined;
  const queryCompare = params.get('compare');
  const querySplit = params.get('split');
  const queryPaper = params.get('paper');
  if (queryPaper === 'white' || queryPaper === 'cream' || queryPaper === 'dark') {
    setPaperTheme(queryPaper);
  }
  if (queryCompare === 'single' || queryCompare === 'side' || queryCompare === 'slider') {
    setCompareMode(queryCompare);
  }
  if (querySplit !== null) {
    const splitVal = Number.parseFloat(querySplit);
    if (Number.isFinite(splitVal)) {
      setSliderSplit(el.viewSlider, el.sliderHandle, splitVal);
    }
  }
  try {
    await refreshDesignList(queryDesign);
    await refreshFontsStatus();
    connectLiveReload();
  } catch (error) {
    el.stageEmpty.textContent = `読み込みに失敗しました: ${error instanceof Error ? error.message : String(error)}`;
    el.stageEmpty.classList.remove('hidden');
  }
}

void init();
