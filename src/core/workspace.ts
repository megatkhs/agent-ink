import { access, copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  AnnotationPayload,
  BackgroundMode,
  DesignSourceResponse,
  DesignSummary,
  DesignVersionInfo,
  FontSpec,
} from '../shared/types.ts';
import { parseSvgDocument } from './svg-layers.ts';

interface DesignMetaFile {
  title?: string;
  description?: string;
  defaultBackground?: BackgroundMode;
  fonts?: FontSpec[];
}

const SAFE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export function assertSafeId(value: string, label: string): string {
  if (!SAFE_ID_PATTERN.test(value) || value.includes('..')) {
    throw new Error(`不正な ${label} です: "${value}"`);
  }
  return value;
}

export function assertWithinDir(baseDir: string, targetPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(prefix)) {
    throw new Error(`許可されたディレクトリ外のパスは参照できません: ${targetPath}`);
  }
  return resolvedTarget;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function toPosixRelative(rootDir: string, targetPath: string): string {
  return path.relative(rootDir, targetPath).split(path.sep).join('/');
}

function formatTimestampDir(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

async function readDesignMeta(metaPath: string): Promise<DesignMetaFile> {
  if (!(await exists(metaPath))) {
    return {};
  }
  try {
    const raw = await readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw) as DesignMetaFile;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeBackground(value: string | undefined): BackgroundMode {
  if (value === 'checker' || value === 'white' || value === 'cream' || value === 'dark') {
    return value;
  }
  return 'dark';
}

async function listHistoryVersions(rootDir: string, designDir: string): Promise<DesignVersionInfo[]> {
  const historyDir = path.join(designDir, 'history');
  if (!(await exists(historyDir))) {
    return [];
  }
  const entries = await readdir(historyDir, { withFileTypes: true });
  const versions: DesignVersionInfo[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.svg')) {
      continue;
    }
    const filePath = path.join(historyDir, entry.name);
    const info = await stat(filePath);
    const id = entry.name.slice(0, -4);
    versions.push({
      id: entry.name,
      label: id,
      relativePath: toPosixRelative(rootDir, filePath),
      updatedAt: info.mtime.toISOString(),
    });
  }

  versions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return versions;
}

export async function listDesigns(rootDir: string): Promise<DesignSummary[]> {
  const designsDir = path.join(rootDir, 'designs');
  if (!(await exists(designsDir))) {
    return [];
  }

  const entries = await readdir(designsDir, { withFileTypes: true });
  const summaries: DesignSummary[] = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      const designDir = path.join(designsDir, entry.name);
      const sourceFile = path.join(designDir, 'source.svg');
      if (!(await exists(sourceFile))) {
        continue;
      }
      const [meta, svgText, info, history, hasLatest] = await Promise.all([
        readDesignMeta(path.join(designDir, 'design.json')),
        readFile(sourceFile, 'utf8'),
        stat(sourceFile),
        listHistoryVersions(rootDir, designDir),
        exists(path.join(rootDir, 'annotations', entry.name, 'latest.json')),
      ]);
      const inspect = parseSvgDocument(svgText);
      summaries.push({
        id: entry.name,
        title: meta.title ?? entry.name,
        description: meta.description ?? '',
        defaultBackground: normalizeBackground(meta.defaultBackground),
        fonts: Array.isArray(meta.fonts) ? meta.fonts : [],
        sourcePath: toPosixRelative(rootDir, sourceFile),
        updatedAt: info.mtime.toISOString(),
        layerCount: inspect.layers.length,
        viewBox: inspect.viewBox,
        history,
        hasLatestAnnotation: hasLatest,
      });
    } else if (entry.isFile() && entry.name.endsWith('.svg')) {
      const sourceFile = path.join(designsDir, entry.name);
      const id = entry.name.slice(0, -4);
      const [svgText, info, hasLatest] = await Promise.all([
        readFile(sourceFile, 'utf8'),
        stat(sourceFile),
        exists(path.join(rootDir, 'annotations', id, 'latest.json')),
      ]);
      const inspect = parseSvgDocument(svgText);
      summaries.push({
        id,
        title: id,
        description: '',
        defaultBackground: 'dark',
        fonts: [],
        sourcePath: toPosixRelative(rootDir, sourceFile),
        updatedAt: info.mtime.toISOString(),
        layerCount: inspect.layers.length,
        viewBox: inspect.viewBox,
        history: [],
        hasLatestAnnotation: hasLatest,
      });
    }
  }

  summaries.sort((a, b) => a.id.localeCompare(b.id));
  return summaries;
}

async function resolveDesignPaths(
  rootDir: string,
  designId: string,
): Promise<{ designDir: string; sourceFile: string; isDirectoryDesign: boolean }> {
  const safeId = assertSafeId(designId, 'designId');
  const designsDir = path.join(rootDir, 'designs');
  const dirCandidate = assertWithinDir(designsDir, path.join(designsDir, safeId));
  const dirSource = path.join(dirCandidate, 'source.svg');

  if (await exists(dirSource)) {
    return { designDir: dirCandidate, sourceFile: dirSource, isDirectoryDesign: true };
  }

  const singleFile = assertWithinDir(designsDir, path.join(designsDir, `${safeId}.svg`));
  if (await exists(singleFile)) {
    return { designDir: designsDir, sourceFile: singleFile, isDirectoryDesign: false };
  }

  throw new Error(`デザイン "${safeId}" が見つかりません。`);
}

export async function readDesignSvg(
  rootDir: string,
  designId: string,
  version?: string,
): Promise<DesignSourceResponse> {
  const { designDir, sourceFile, isDirectoryDesign } = await resolveDesignPaths(rootDir, designId);
  let targetFile = sourceFile;
  let resolvedVersion = 'source';

  if (version && version !== 'source') {
    if (!isDirectoryDesign) {
      throw new Error(`単独 SVG デザイン "${designId}" には履歴バージョンがありません。`);
    }
    const safeVersion = assertSafeId(version, 'version');
    const historyName = safeVersion.endsWith('.svg') ? safeVersion : `${safeVersion}.svg`;
    const historyDir = path.join(designDir, 'history');
    targetFile = assertWithinDir(historyDir, path.join(historyDir, historyName));
    if (!(await exists(targetFile))) {
      throw new Error(`履歴バージョン "${historyName}" が見つかりません。`);
    }
    resolvedVersion = historyName;
  }

  const [svgText, info] = await Promise.all([readFile(targetFile, 'utf8'), stat(targetFile)]);
  const inspect = parseSvgDocument(svgText);

  return {
    id: designId,
    version: resolvedVersion,
    sourcePath: toPosixRelative(rootDir, targetFile),
    svgText,
    inspect,
    updatedAt: info.mtime.toISOString(),
  };
}

export async function saveDesignSnapshot(
  rootDir: string,
  designId: string,
  label?: string,
): Promise<DesignVersionInfo> {
  const { designDir, sourceFile, isDirectoryDesign } = await resolveDesignPaths(rootDir, designId);
  if (!isDirectoryDesign) {
    throw new Error(`スナップショット保存は designs/<id>/source.svg 形式のデザインのみ対応しています。`);
  }

  const historyDir = path.join(designDir, 'history');
  await mkdir(historyDir, { recursive: true });

  const baseName = label?.trim()
    ? assertSafeId(label.trim().replace(/\.svg$/i, ''), 'label')
    : `snapshot-${formatTimestampDir(new Date())}`;

  let fileName = `${baseName}.svg`;
  let targetFile = assertWithinDir(historyDir, path.join(historyDir, fileName));
  if (await exists(targetFile)) {
    fileName = `${baseName}-${formatTimestampDir(new Date())}.svg`;
    targetFile = assertWithinDir(historyDir, path.join(historyDir, fileName));
  }

  await copyFile(sourceFile, targetFile);
  const info = await stat(targetFile);

  return {
    id: fileName,
    label: fileName.slice(0, -4),
    relativePath: toPosixRelative(rootDir, targetFile),
    updatedAt: info.mtime.toISOString(),
  };
}

export async function saveAnnotationExport(
  rootDir: string,
  payload: AnnotationPayload,
  pngBuffer: Buffer,
  markdownBuilder: (artifacts: { pngPath: string; jsonPath: string; mdPath: string }) => string,
): Promise<{
  timestampDir: string;
  pngPath: string;
  jsonPath: string;
  mdPath: string;
  markdown: string;
}> {
  const safeId = assertSafeId(payload.designId, 'designId');
  const annotationsRoot = path.join(rootDir, 'annotations');
  const designAnnotationDir = assertWithinDir(annotationsRoot, path.join(annotationsRoot, safeId));
  const stamp = formatTimestampDir(new Date());
  const runDir = assertWithinDir(designAnnotationDir, path.join(designAnnotationDir, stamp));

  await mkdir(runDir, { recursive: true });

  const pngFile = path.join(runDir, 'annotated.png');
  const jsonFile = path.join(runDir, 'annotation.json');
  const mdFile = path.join(runDir, 'annotation.md');

  const artifacts = {
    pngPath: toPosixRelative(rootDir, pngFile),
    jsonPath: toPosixRelative(rootDir, jsonFile),
    mdPath: toPosixRelative(rootDir, mdFile),
  };

  const markdown = markdownBuilder(artifacts);
  const jsonText = `${JSON.stringify(payload, null, 2)}\n`;

  await Promise.all([
    writeFile(pngFile, pngBuffer),
    writeFile(jsonFile, jsonText, 'utf8'),
    writeFile(mdFile, markdown, 'utf8'),
    writeFile(path.join(designAnnotationDir, 'latest.png'), pngBuffer),
    writeFile(path.join(designAnnotationDir, 'latest.json'), jsonText, 'utf8'),
    writeFile(path.join(designAnnotationDir, 'latest.md'), markdown, 'utf8'),
  ]);

  return {
    timestampDir: toPosixRelative(rootDir, runDir),
    pngPath: artifacts.pngPath,
    jsonPath: artifacts.jsonPath,
    mdPath: artifacts.mdPath,
    markdown,
  };
}

export async function readLatestAnnotation(
  rootDir: string,
  designId: string,
): Promise<AnnotationPayload | null> {
  const safeId = assertSafeId(designId, 'designId');
  const annotationsRoot = path.join(rootDir, 'annotations');
  const latestFile = assertWithinDir(annotationsRoot, path.join(annotationsRoot, safeId, 'latest.json'));

  if (!(await exists(latestFile))) {
    return null;
  }
  const raw = await readFile(latestFile, 'utf8');
  return JSON.parse(raw) as AnnotationPayload;
}
