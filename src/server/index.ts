import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildFontsCss,
  collectLocalFontFiles,
  getFontsCacheDir,
  getFontsStatus,
  registerFontDeclaration,
  syncFonts,
} from '../core/fonts.ts';
import { renderSvgToPng } from '../core/render.ts';
import { composeAnnotatedSvg, composeProofSheetSvg } from '../core/svg-layers.ts';
import {
  assertSafeId,
  assertWithinDir,
  listDesigns,
  readDesignSvg,
  readLatestAnnotation,
  saveAnnotationExport,
  saveDesignSnapshot,
} from '../core/workspace.ts';
import { generateAnnotationMarkdown } from '../shared/annotation-svg.ts';
import { computeProofSheetLayout } from '../shared/proof-sheet.ts';
import type { AnnotationPayload, ExportAnnotationResponse } from '../shared/types.ts';
import { DesignWatcher } from './watcher.ts';

const MAX_BODY_BYTES = 10 * 1024 * 1024;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export interface StartServerOptions {
  rootDir: string;
  host: string;
  port: number;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message });
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error('リクエストボディが上限 (10MB) を超えています。');
    }
    chunks.push(buf);
  }

  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) {
    return {} as T;
  }
  return JSON.parse(text) as T;
}

function isTailscaleIpv4(address: string): boolean {
  const parts = address.split('.').map((p) => Number.parseInt(p, 10));
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function collectAccessUrls(host: string, port: number): { local: string; network: string[]; tailscale: string[] } {
  const localHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const local = `http://${localHost}:${port}`;
  const network: string[] = [];
  const tailscale: string[] = [];

  if (host === '0.0.0.0' || host === '::') {
    const interfaces = os.networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      if (!entries) {
        continue;
      }
      for (const entry of entries) {
        if (entry.family !== 'IPv4' || entry.internal) {
          continue;
        }
        const url = `http://${entry.address}:${port}`;
        if (isTailscaleIpv4(entry.address)) {
          tailscale.push(url);
        } else {
          network.push(url);
        }
      }
    }
  }

  return { local, network, tailscale };
}

async function serveStatic(distDir: string, pathname: string, res: ServerResponse): Promise<boolean> {
  if (!existsSync(distDir)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><html lang="ja"><meta charset="utf-8"><title>agent-ink</title><body style="font-family:sans-serif;background:#14171f;color:#eef2ff;padding:2rem;line-height:1.6"><h1>agent-ink</h1><p>ビューアがまだビルドされていません。</p><pre style="background:#0b0d12;padding:1rem;border-radius:8px">pnpm run build\npnpm run serve</pre><p>開発モードを使う場合は <code>pnpm run dev:server</code> と <code>pnpm run dev:viewer</code> を起動してください。</p></body></html>`,
    );
    return true;
  }

  const decoded = decodeURIComponent(pathname);
  const safePath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  let targetFile: string;
  try {
    targetFile = assertWithinDir(distDir, path.join(distDir, safePath));
  } catch {
    return false;
  }

  if (existsSync(targetFile)) {
    const info = await stat(targetFile);
    if (info.isFile()) {
      const ext = path.extname(targetFile).toLowerCase();
      const content = await readFile(targetFile);
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      });
      res.end(content);
      return true;
    }
  }

  if (!path.extname(safePath)) {
    const indexFile = path.join(distDir, 'index.html');
    if (existsSync(indexFile)) {
      const content = await readFile(indexFile);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(content);
      return true;
    }
  }

  return false;
}

export async function startServer(options: StartServerOptions): Promise<{
  server: http.Server;
  url: string;
  close: () => Promise<void>;
}> {
  const rootDir = path.resolve(options.rootDir);
  const distDir = path.join(rootDir, 'dist', 'viewer');
  const watcher = new DesignWatcher(rootDir);
  watcher.start();

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const rawUrl = req.url ?? '/';
    const url = new URL(rawUrl, `http://${req.headers.host ?? '127.0.0.1'}`);
    const pathname = url.pathname;

    try {
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { status: 'ok', time: new Date().toISOString() });
        return;
      }

      if (method === 'GET' && pathname === '/api/events') {
        watcher.addClient(res);
        return;
      }

      if (method === 'GET' && pathname === '/api/fonts') {
        const status = await getFontsStatus(rootDir);
        sendJson(res, 200, status);
        return;
      }

      if (method === 'GET' && pathname === '/api/fonts.css') {
        const status = await getFontsStatus(rootDir);
        const css = buildFontsCss(status.cached);
        res.writeHead(200, {
          'Content-Type': 'text/css; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(css);
        return;
      }

      const fontFileMatch = pathname.match(/^\/api\/fonts\/files\/([^/]+)$/);
      if (method === 'GET' && fontFileMatch) {
        const fileName = assertSafeId(decodeURIComponent(fontFileMatch[1]), 'fileName');
        const ext = path.extname(fileName).toLowerCase();
        if (ext !== '.ttf' && ext !== '.otf') {
          sendError(res, 400, '配信可能なフォントは .ttf / .otf のみです。');
          return;
        }
        const fontsDir = getFontsCacheDir(rootDir);
        const filePath = assertWithinDir(fontsDir, path.join(fontsDir, fileName));
        if (!existsSync(filePath)) {
          sendError(res, 404, '指定されたフォントファイルが見つかりません。');
          return;
        }
        const content = await readFile(filePath);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
          'Cache-Control': 'public, max-age=86400',
        });
        res.end(content);
        return;
      }

      if (method === 'POST' && pathname === '/api/fonts/sync') {
        const body = await readJsonBody<{
          family?: string;
          weights?: number[];
          italic?: boolean;
          designId?: string;
          force?: boolean;
        }>(req);

        let registeredIn: string | null = null;
        if (body.family && body.family.trim().length > 0) {
          registeredIn = await registerFontDeclaration(
            rootDir,
            {
              family: body.family.trim(),
              weights: body.weights,
              italic: body.italic,
            },
            body.designId,
          );
        }

        const syncResult = await syncFonts(rootDir, {
          force: Boolean(body.force),
        });
        const status = await getFontsStatus(rootDir);
        sendJson(res, 200, {
          registeredIn,
          downloaded: syncResult.downloaded,
          skipped: syncResult.skipped,
          totalCached: syncResult.totalCached,
          status,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/designs') {
        const designs = await listDesigns(rootDir);
        sendJson(res, 200, { designs });
        return;
      }

      const sourceMatch = pathname.match(/^\/api\/designs\/([^/]+)\/source$/);
      if (method === 'GET' && sourceMatch) {
        const designId = decodeURIComponent(sourceMatch[1]);
        const version = url.searchParams.get('version') ?? undefined;
        const result = await readDesignSvg(rootDir, designId, version);
        sendJson(res, 200, result);
        return;
      }

      const snapshotMatch = pathname.match(/^\/api\/designs\/([^/]+)\/snapshot$/);
      if (method === 'POST' && snapshotMatch) {
        const designId = decodeURIComponent(snapshotMatch[1]);
        const body = await readJsonBody<{ label?: string }>(req);
        const created = await saveDesignSnapshot(rootDir, designId, body.label);
        sendJson(res, 201, { version: created });
        return;
      }

      const annotationsGetMatch = pathname.match(/^\/api\/designs\/([^/]+)\/annotations$/);
      if (method === 'GET' && annotationsGetMatch) {
        const designId = decodeURIComponent(annotationsGetMatch[1]);
        const latest = await readLatestAnnotation(rootDir, designId);
        sendJson(res, 200, { annotation: latest });
        return;
      }

      const annotationsExportMatch = pathname.match(/^\/api\/designs\/([^/]+)\/annotations\/export$/);
      if (method === 'POST' && annotationsExportMatch) {
        const designId = assertSafeId(decodeURIComponent(annotationsExportMatch[1]), 'designId');
        const body = await readJsonBody<AnnotationPayload>(req);
        const design = await readDesignSvg(rootDir, designId);

        const defaultLayout = computeProofSheetLayout(design.inspect.viewBox);
        const proofMargin =
          typeof body.proofMargin === 'number' && Number.isFinite(body.proofMargin) && body.proofMargin >= 0
            ? Math.round(body.proofMargin)
            : defaultLayout.margin;
        const paperTheme = body.paperTheme ?? 'white';

        const payload: AnnotationPayload = {
          schemaVersion: 1,
          designId,
          sourcePath: design.sourcePath,
          exportedAt: body.exportedAt || new Date().toISOString(),
          background: body.background ?? 'dark',
          paperTheme,
          proofMargin,
          viewBox: design.inspect.viewBox,
          layers: design.inspect.layers,
          annotations: Array.isArray(body.annotations) ? body.annotations : [],
          summaryNote: typeof body.summaryNote === 'string' ? body.summaryNote : '',
          visibilityOverrides: body.visibilityOverrides,
        };

        const fontFiles = await collectLocalFontFiles(rootDir);
        const useProofSheet = proofMargin > 0;
        const composedSvg = useProofSheet
          ? composeProofSheetSvg(design.svgText, payload.annotations, payload.viewBox, {
              designId,
              background: payload.background,
              paperTheme,
              proofMargin,
              visibilityOverrides: payload.visibilityOverrides,
            })
          : composeAnnotatedSvg(
              design.svgText,
              payload.annotations,
              payload.viewBox,
              payload.visibilityOverrides,
            );
        const pngBuffer = await renderSvgToPng(composedSvg, {
          background: useProofSheet ? undefined : payload.background,
          engine: 'resvg',
          fontFiles,
        });

        const saved = await saveAnnotationExport(rootDir, payload, pngBuffer, (artifacts) =>
          generateAnnotationMarkdown(payload, artifacts),
        );

        const response: ExportAnnotationResponse = {
          designId,
          timestampDir: saved.timestampDir,
          pngPath: saved.pngPath,
          jsonPath: saved.jsonPath,
          mdPath: saved.mdPath,
          latestPngUrl: `/api/annotations/${encodeURIComponent(designId)}/latest.png?t=${Date.now()}`,
          latestJsonUrl: `/api/annotations/${encodeURIComponent(designId)}/latest.json?t=${Date.now()}`,
          latestMdUrl: `/api/annotations/${encodeURIComponent(designId)}/latest.md?t=${Date.now()}`,
          markdown: saved.markdown,
        };

        sendJson(res, 200, response);
        return;
      }

      const annotationFileMatch = pathname.match(/^\/api\/annotations\/([^/]+)\/([^/]+)$/);
      if (method === 'GET' && annotationFileMatch) {
        const designId = assertSafeId(decodeURIComponent(annotationFileMatch[1]), 'designId');
        const fileName = assertSafeId(decodeURIComponent(annotationFileMatch[2]), 'fileName');
        const baseDir = path.join(rootDir, 'annotations', designId);
        const filePath = assertWithinDir(baseDir, path.join(baseDir, fileName));
        if (!existsSync(filePath)) {
          sendError(res, 404, '指定された注釈ファイルが見つかりません。');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        const content = await readFile(filePath);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        res.end(content);
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendError(res, 404, 'API エンドポイントが見つかりません。');
        return;
      }

      const handled = await serveStatic(distDir, pathname, res);
      if (!handled) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = /見つかりません/.test(message) ? 404 : /不正な|許可された|上限/.test(message) ? 400 : 500;
      sendError(res, status, message);
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const urls = collectAccessUrls(options.host, options.port);
  console.log(`agent-ink サーバを起動しました:`);
  console.log(`  Local:     ${urls.local}`);
  for (const tsUrl of urls.tailscale) {
    console.log(`  Tailscale: ${tsUrl}`);
  }
  for (const netUrl of urls.network) {
    console.log(`  LAN:       ${netUrl}`);
  }

  return {
    server,
    url: urls.local,
    close: async () => {
      watcher.close();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
