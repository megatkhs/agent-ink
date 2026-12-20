import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Resvg } from '@resvg/resvg-js';

const execFileAsync = promisify(execFile);

export type RenderEngine = 'resvg' | 'inkscape';

export interface RenderOptions {
  engine?: RenderEngine;
  scale?: number;
  width?: number;
  background?: string;
  fontFiles?: string[];
}

export function resolveBackgroundColor(bg?: string): string | undefined {
  if (!bg) {
    return undefined;
  }
  const normalized = bg.trim().toLowerCase();
  if (normalized === 'checker' || normalized === 'transparent' || normalized === 'none') {
    return undefined;
  }
  if (normalized === 'white') {
    return '#ffffff';
  }
  if (normalized === 'cream') {
    return '#f7f1e3';
  }
  if (normalized === 'dark') {
    return '#14171f';
  }
  return bg.trim();
}

async function renderWithInkscape(svgText: string, options: RenderOptions): Promise<Buffer> {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'agent-ink-inkscape-'));
  const inputPath = path.join(tempDir, 'input.svg');
  const outputPath = path.join(tempDir, 'output.png');

  try {
    await writeFile(inputPath, svgText, 'utf8');
    const args = [inputPath, `--export-filename=${outputPath}`];
    if (options.width && options.width > 0) {
      args.push(`--export-width=${Math.round(options.width)}`);
    } else if (options.scale && options.scale > 0 && options.scale !== 1) {
      args.push(`--export-dpi=${Math.round(96 * options.scale)}`);
    }
    const bg = resolveBackgroundColor(options.background);
    if (bg) {
      args.push(`--export-background=${bg}`);
      args.push('--export-background-opacity=1');
    }

    try {
      await execFileAsync('inkscape', args);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        throw new Error(
          'Inkscape CLI が見つかりません。Inkscape をインストールするか、`--engine resvg`（既定）を使用してください。',
        );
      }
      throw error;
    }

    return await readFile(outputPath);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function renderSvgToPng(svgText: string, options: RenderOptions = {}): Promise<Buffer> {
  const engine = options.engine ?? 'resvg';
  if (engine === 'inkscape') {
    return renderWithInkscape(svgText, options);
  }

  const background = resolveBackgroundColor(options.background);
  const fitTo =
    options.width && options.width > 0
      ? { mode: 'width' as const, value: Math.round(options.width) }
      : options.scale && options.scale > 0 && options.scale !== 1
        ? { mode: 'zoom' as const, value: options.scale }
        : { mode: 'original' as const };

  const resvg = new Resvg(svgText, {
    background,
    fitTo,
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'DejaVu Sans',
      fontFiles: options.fontFiles ?? [],
    },
  });

  const rendered = resvg.render();
  return Buffer.from(rendered.asPng());
}
