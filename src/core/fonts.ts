import { execFile } from 'node:child_process';
import { access, copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  CachedFontFace,
  FontManifest,
  FontSpec,
  FontsStatusResponse,
} from '../shared/types.ts';
import { assertSafeId, assertWithinDir } from './workspace.ts';

const execFileAsync = promisify(execFile);

const GOOGLE_FONTS_USER_AGENT = 'agent-ink/0.1';
const FONT_EXTS = new Set(['.ttf', '.otf']);

export interface ParsedFontFace {
  family: string;
  weight: number;
  style: 'normal' | 'italic';
  url: string;
}

export interface MergedFontDeclaration {
  family: string;
  weights: number[];
  italic: boolean;
  sources: string[];
}

export interface SyncFontsOptions {
  specs?: FontSpec[];
  force?: boolean;
  fetchImpl?: typeof fetch;
}

export interface SyncFontsResult {
  downloaded: CachedFontFace[];
  skipped: number;
  totalCached: number;
}

interface FontDeclarationFile {
  fonts?: FontSpec[];
  [key: string]: unknown;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function getFontsCacheDir(rootDir: string): string {
  return path.join(rootDir, 'assets', 'fonts');
}

export function getFontManifestPath(rootDir: string): string {
  return path.join(getFontsCacheDir(rootDir), 'manifest.json');
}

export function slugifyFontFamily(family: string): string {
  const slug = family
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'font';
}

function normalizeWeights(weights?: number[]): number[] {
  const raw = weights && weights.length > 0 ? weights : [400];
  const unique = new Set<number>();
  for (const w of raw) {
    if (Number.isFinite(w) && w >= 100 && w <= 900) {
      unique.add(Math.round(w));
    }
  }
  const list = Array.from(unique).sort((a, b) => a - b);
  return list.length > 0 ? list : [400];
}

export function buildGoogleFontsCssUrl(spec: FontSpec): string {
  const family = spec.family.trim();
  if (!family) {
    throw new Error('フォントファミリ名が空です。');
  }
  const encodedFamily = encodeURIComponent(family).replace(/%20/g, '+');
  const weights = normalizeWeights(spec.weights);
  const italic = Boolean(spec.italic);

  if (italic) {
    const tuples = [
      ...weights.map((w) => `0,${w}`),
      ...weights.map((w) => `1,${w}`),
    ];
    return `https://fonts.googleapis.com/css2?family=${encodedFamily}:ital,wght@${tuples.join(';')}`;
  }

  if (weights.length === 1 && weights[0] === 400) {
    return `https://fonts.googleapis.com/css2?family=${encodedFamily}`;
  }

  return `https://fonts.googleapis.com/css2?family=${encodedFamily}:wght@${weights.join(';')}`;
}

export function parseGoogleFontsCss(cssText: string): ParsedFontFace[] {
  const faces: ParsedFontFace[] = [];
  const blockPattern = /@font-face\s*\{([\s\S]*?)\}/gi;
  let blockMatch: RegExpExecArray | null = null;

  while ((blockMatch = blockPattern.exec(cssText)) !== null) {
    const body = blockMatch[1];
    const familyMatch = body.match(/font-family\s*:\s*(['"]?)([^;'"]+)\1\s*;/i);
    const styleMatch = body.match(/font-style\s*:\s*([^;\s]+)\s*;/i);
    const weightMatch = body.match(/font-weight\s*:\s*(\d+)\s*;/i);
    const urlMatch = body.match(/src\s*:[^;]*url\(\s*(['"]?)([^)'"]+)\1\s*\)/i);

    if (!familyMatch || !urlMatch) {
      continue;
    }

    const url = urlMatch[2].trim();
    const lowerUrl = url.toLowerCase().split('?')[0];
    if (!lowerUrl.endsWith('.ttf') && !lowerUrl.endsWith('.otf')) {
      continue;
    }

    const style = styleMatch?.[1]?.toLowerCase() === 'italic' ? 'italic' : 'normal';
    const weight = weightMatch ? Number.parseInt(weightMatch[1], 10) : 400;

    faces.push({
      family: familyMatch[2].trim(),
      weight: Number.isFinite(weight) ? weight : 400,
      style,
      url,
    });
  }

  return faces;
}

export function mergeFontSpecs(
  entries: Array<{ source: string; specs: FontSpec[] }>,
): MergedFontDeclaration[] {
  const map = new Map<
    string,
    { family: string; weights: Set<number>; italic: boolean; sources: Set<string> }
  >();

  for (const entry of entries) {
    for (const spec of entry.specs) {
      const family = spec.family.trim();
      if (!family) {
        continue;
      }
      const key = family.toLowerCase();
      let current = map.get(key);
      if (!current) {
        current = {
          family,
          weights: new Set<number>(),
          italic: false,
          sources: new Set<string>(),
        };
        map.set(key, current);
      }
      for (const w of normalizeWeights(spec.weights)) {
        current.weights.add(w);
      }
      if (spec.italic) {
        current.italic = true;
      }
      current.sources.add(entry.source);
    }
  }

  const merged: MergedFontDeclaration[] = [];
  for (const item of map.values()) {
    merged.push({
      family: item.family,
      weights: Array.from(item.weights).sort((a, b) => a - b),
      italic: item.italic,
      sources: Array.from(item.sources).sort(),
    });
  }

  merged.sort((a, b) => a.family.localeCompare(b.family));
  return merged;
}

async function readJsonFontSpecs(filePath: string): Promise<FontSpec[]> {
  if (!(await exists(filePath))) {
    return [];
  }
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as FontDeclarationFile;
    if (!parsed || !Array.isArray(parsed.fonts)) {
      return [];
    }
    return parsed.fonts.filter(
      (item): item is FontSpec =>
        Boolean(item) && typeof item === 'object' && typeof item.family === 'string' && item.family.trim().length > 0,
    );
  } catch {
    return [];
  }
}

export async function collectDeclaredFonts(rootDir: string): Promise<MergedFontDeclaration[]> {
  const entries: Array<{ source: string; specs: FontSpec[] }> = [];

  const rootFontsFile = path.join(rootDir, 'fonts.json');
  const rootSpecs = await readJsonFontSpecs(rootFontsFile);
  if (rootSpecs.length > 0) {
    entries.push({ source: 'fonts.json', specs: rootSpecs });
  }

  const designsDir = path.join(rootDir, 'designs');
  if (await exists(designsDir)) {
    const dirEntries = await readdir(designsDir, { withFileTypes: true });
    for (const dirEntry of dirEntries) {
      if (!dirEntry.isDirectory()) {
        continue;
      }
      const metaPath = path.join(designsDir, dirEntry.name, 'design.json');
      const specs = await readJsonFontSpecs(metaPath);
      if (specs.length > 0) {
        entries.push({
          source: `designs/${dirEntry.name}/design.json`,
          specs,
        });
      }
    }
  }

  return mergeFontSpecs(entries);
}

export async function readFontManifest(rootDir: string): Promise<FontManifest> {
  const manifestPath = getFontManifestPath(rootDir);
  if (!(await exists(manifestPath))) {
    return { schemaVersion: 1, faces: [] };
  }
  try {
    const raw = await readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as FontManifest;
    if (!parsed || !Array.isArray(parsed.faces)) {
      return { schemaVersion: 1, faces: [] };
    }
    return { schemaVersion: 1, faces: parsed.faces };
  } catch {
    return { schemaVersion: 1, faces: [] };
  }
}

export async function writeFontManifest(rootDir: string, manifest: FontManifest): Promise<void> {
  const cacheDir = getFontsCacheDir(rootDir);
  await mkdir(cacheDir, { recursive: true });
  const sortedFaces = [...manifest.faces].sort((a, b) => {
    const byFamily = a.family.localeCompare(b.family);
    if (byFamily !== 0) return byFamily;
    if (a.weight !== b.weight) return a.weight - b.weight;
    return a.style.localeCompare(b.style);
  });
  await writeFile(
    getFontManifestPath(rootDir),
    `${JSON.stringify({ schemaVersion: 1, faces: sortedFaces }, null, 2)}\n`,
    'utf8',
  );
}

export async function collectLocalFontFiles(rootDir: string): Promise<string[]> {
  const cacheDir = getFontsCacheDir(rootDir);
  if (!(await exists(cacheDir))) {
    return [];
  }
  const entries = await readdir(cacheDir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const ext = path.extname(entry.name).toLowerCase();
    if (FONT_EXTS.has(ext)) {
      files.push(path.join(cacheDir, entry.name));
    }
  }
  files.sort();
  return files;
}

function makeFaceKey(family: string, weight: number, style: 'normal' | 'italic'): string {
  return `${family.trim().toLowerCase()}|${weight}|${style}`;
}

export async function getFontsStatus(rootDir: string): Promise<FontsStatusResponse> {
  const [declared, manifest, localFiles] = await Promise.all([
    collectDeclaredFonts(rootDir),
    readFontManifest(rootDir),
    collectLocalFontFiles(rootDir),
  ]);

  const localNames = new Set(localFiles.map((filePath) => path.basename(filePath)));
  const cached: CachedFontFace[] = [];
  const registeredFiles = new Set<string>();
  const cachedKeys = new Set<string>();

  for (const face of manifest.faces) {
    if (!localNames.has(face.fileName)) {
      continue;
    }
    cached.push(face);
    registeredFiles.add(face.fileName);
    cachedKeys.add(makeFaceKey(face.family, face.weight, face.style));
  }

  // assets/fonts/ に手動配置された未登録フォントも拾う
  for (const filePath of localFiles) {
    const fileName = path.basename(filePath);
    if (registeredFiles.has(fileName)) {
      continue;
    }
    const info = await stat(filePath);
    const stem = path.basename(fileName, path.extname(fileName));
    cached.push({
      family: stem,
      weight: 400,
      style: 'normal',
      fileName,
      sourceUrl: '',
      provider: 'local',
      bytes: info.size,
      fetchedAt: info.mtime.toISOString(),
    });
  }

  const missing: FontsStatusResponse['missing'] = [];
  for (const decl of declared) {
    const styles: Array<'normal' | 'italic'> = decl.italic ? ['normal', 'italic'] : ['normal'];
    for (const style of styles) {
      for (const weight of decl.weights) {
        const key = makeFaceKey(decl.family, weight, style);
        if (!cachedKeys.has(key)) {
          missing.push({ family: decl.family, weight, style });
        }
      }
    }
  }

  return { declared, cached, missing };
}

function escapeCssString(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
}

export function buildFontsCss(faces: CachedFontFace[]): string {
  if (faces.length === 0) {
    return '/* agent-ink: cached fonts none */\n';
  }
  const blocks: string[] = [];
  for (const face of faces) {
    const ext = path.extname(face.fileName).toLowerCase();
    const format = ext === '.otf' ? 'opentype' : 'truetype';
    const url = `/api/fonts/files/${encodeURIComponent(face.fileName)}`;
    blocks.push(
      [
        '@font-face {',
        `  font-family: '${escapeCssString(face.family)}';`,
        `  font-style: ${face.style};`,
        `  font-weight: ${face.weight};`,
        '  font-display: swap;',
        `  src: url('${url}') format('${format}');`,
        '}',
      ].join('\n'),
    );
  }
  return `${blocks.join('\n\n')}\n`;
}

function buildFontFileName(family: string, weight: number, style: 'normal' | 'italic', url: string): string {
  const cleanUrl = url.toLowerCase().split('?')[0];
  const ext = cleanUrl.endsWith('.otf') ? '.otf' : '.ttf';
  const suffix = style === 'italic' ? `-${weight}-italic` : `-${weight}`;
  return `${slugifyFontFamily(family)}${suffix}${ext}`;
}

export async function syncFonts(
  rootDir: string,
  options: SyncFontsOptions = {},
): Promise<SyncFontsResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const force = Boolean(options.force);
  const cacheDir = getFontsCacheDir(rootDir);
  await mkdir(cacheDir, { recursive: true });

  const specs: FontSpec[] = options.specs && options.specs.length > 0
    ? options.specs
    : await collectDeclaredFonts(rootDir);

  if (specs.length === 0) {
    const existing = await readFontManifest(rootDir);
    return { downloaded: [], skipped: 0, totalCached: existing.faces.length };
  }

  const manifest = await readFontManifest(rootDir);
  const faceMap = new Map<string, CachedFontFace>();
  for (const face of manifest.faces) {
    const filePath = path.join(cacheDir, face.fileName);
    if (await exists(filePath)) {
      faceMap.set(makeFaceKey(face.family, face.weight, face.style), face);
    }
  }

  const downloaded: CachedFontFace[] = [];
  let skipped = 0;

  for (const spec of specs) {
    const weights = normalizeWeights(spec.weights);
    const styles: Array<'normal' | 'italic'> = spec.italic ? ['normal', 'italic'] : ['normal'];
    const needed = styles.flatMap((style) =>
      weights.map((weight) => ({ weight, style })),
    );

    const allCached = !force && needed.every((n) => faceMap.has(makeFaceKey(spec.family, n.weight, n.style)));
    if (allCached) {
      skipped += needed.length;
      continue;
    }

    const cssUrl = buildGoogleFontsCssUrl({
      family: spec.family,
      weights,
      italic: spec.italic,
    });
    const cssRes = await fetchFn(cssUrl, {
      headers: { 'User-Agent': GOOGLE_FONTS_USER_AGENT },
    });
    if (!cssRes.ok) {
      throw new Error(
        `Google Fonts の取得に失敗しました: "${spec.family}" (weights=${weights.join(',')}) — HTTP ${cssRes.status}`,
      );
    }

    const cssText = await cssRes.text();
    const parsedFaces = parseGoogleFontsCss(cssText);
    if (parsedFaces.length === 0) {
      throw new Error(
        `Google Fonts CSS から TTF/OTF URL を抽出できませんでした: "${spec.family}" (weights=${weights.join(',')})`,
      );
    }

    for (const target of needed) {
      const key = makeFaceKey(spec.family, target.weight, target.style);
      if (!force && faceMap.has(key)) {
        skipped += 1;
        continue;
      }

      const match = parsedFaces.find(
        (f) => f.weight === target.weight && f.style === target.style,
      );
      if (!match) {
        throw new Error(
          `フォント "${spec.family}" に要求されたウェイト/スタイル (weight=${target.weight}, style=${target.style}) が見つかりません。`,
        );
      }

      const fontRes = await fetchFn(match.url);
      if (!fontRes.ok) {
        throw new Error(
          `フォントファイルのダウンロードに失敗しました: "${spec.family}" (${match.url}) — HTTP ${fontRes.status}`,
        );
      }

      const buffer = Buffer.from(await fontRes.arrayBuffer());
      if (buffer.byteLength === 0) {
        throw new Error(`ダウンロードしたフォントファイルが空です: "${spec.family}"`);
      }

      const fileName = buildFontFileName(match.family, match.weight, match.style, match.url);
      const targetPath = assertWithinDir(cacheDir, path.join(cacheDir, fileName));
      await writeFile(targetPath, buffer);

      const entry: CachedFontFace = {
        family: match.family,
        weight: match.weight,
        style: match.style,
        fileName,
        sourceUrl: match.url,
        provider: 'google-fonts',
        bytes: buffer.byteLength,
        fetchedAt: new Date().toISOString(),
      };
      faceMap.set(key, entry);
      downloaded.push(entry);
    }
  }

  const nextFaces = Array.from(faceMap.values());
  await writeFontManifest(rootDir, { schemaVersion: 1, faces: nextFaces });

  return {
    downloaded,
    skipped,
    totalCached: nextFaces.length,
  };
}

export async function registerFontDeclaration(
  rootDir: string,
  spec: FontSpec,
  designId?: string,
): Promise<string> {
  const family = spec.family.trim();
  if (!family) {
    throw new Error('フォントファミリ名を指定してください。');
  }
  const normalizedSpec: FontSpec = {
    family,
    weights: normalizeWeights(spec.weights),
    ...(spec.italic ? { italic: true } : {}),
  };

  let targetFile: string;
  if (designId) {
    const safeId = assertSafeId(designId, 'designId');
    const designsDir = path.join(rootDir, 'designs');
    const designDir = assertWithinDir(designsDir, path.join(designsDir, safeId));
    if (!(await exists(designDir))) {
      throw new Error(`デザイン "${safeId}" が見つかりません。`);
    }
    targetFile = path.join(designDir, 'design.json');
  } else {
    targetFile = path.join(rootDir, 'fonts.json');
  }

  let data: FontDeclarationFile = {};
  if (await exists(targetFile)) {
    const raw = await readFile(targetFile, 'utf8');
    data = (JSON.parse(raw) as FontDeclarationFile) ?? {};
  }

  const existing = Array.isArray(data.fonts) ? data.fonts : [];
  const merged = mergeFontSpecs([
    { source: 'existing', specs: existing },
    { source: 'new', specs: [normalizedSpec] },
  ]);

  data.fonts = merged.map((m) => ({
    family: m.family,
    weights: m.weights,
    ...(m.italic ? { italic: true } : {}),
  }));

  await writeFile(targetFile, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return path.relative(rootDir, targetFile).split(path.sep).join('/');
}

export async function installFontsToUserLocal(
  rootDir: string,
): Promise<{ targetDir: string; copied: string[] }> {
  const files = await collectLocalFontFiles(rootDir);
  if (files.length === 0) {
    throw new Error('キャッシュされたフォントがありません。先に `fonts sync` を実行してください。');
  }

  const targetDir = path.join(os.homedir(), '.local', 'share', 'fonts', 'agent-ink');
  await mkdir(targetDir, { recursive: true });

  const copied: string[] = [];
  for (const srcFile of files) {
    const name = path.basename(srcFile);
    await copyFile(srcFile, path.join(targetDir, name));
    copied.push(name);
  }

  try {
    await execFileAsync('fc-cache', ['-f', targetDir]);
  } catch {
    // fc-cache がない環境でもコピー自体は成功扱いとする
  }

  return { targetDir, copied };
}
