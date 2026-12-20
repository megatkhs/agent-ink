import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { optimize, type PluginConfig } from 'svgo';

export interface ExportOptimizedOptions {
  precision?: number;
  keepIds?: boolean;
}

export function exportOptimizedSvg(svgText: string, options: ExportOptimizedOptions = {}): string {
  const floatPrecision = options.precision ?? 2;
  const keepIds = options.keepIds ?? false;

  const plugins: PluginConfig[] = [
    {
      name: 'preset-default',
      params: {
        overrides: {
          cleanupIds: keepIds ? false : undefined,
        },
      },
    },
    'removeEditorsNSData',
  ];

  const result = optimize(svgText, {
    multipass: true,
    floatPrecision,
    plugins,
  });

  return result.data;
}

export async function exportOptimizedSvgFile(
  inputPath: string,
  outputPath: string,
  options: ExportOptimizedOptions = {},
): Promise<{ inputBytes: number; outputBytes: number }> {
  const resolvedInput = path.resolve(inputPath);
  const resolvedOutput = path.resolve(outputPath);

  if (resolvedInput === resolvedOutput) {
    throw new Error(
      '正本 SVG を直接上書きすることはできません。配布用の別パス（例: exports/output.svg）を指定してください。',
    );
  }

  const inputSvg = await readFile(resolvedInput, 'utf8');
  const optimizedSvg = exportOptimizedSvg(inputSvg, options);

  await mkdir(path.dirname(resolvedOutput), { recursive: true });
  await writeFile(resolvedOutput, optimizedSvg, 'utf8');

  return {
    inputBytes: Buffer.byteLength(inputSvg, 'utf8'),
    outputBytes: Buffer.byteLength(optimizedSvg, 'utf8'),
  };
}
