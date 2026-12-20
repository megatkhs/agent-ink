import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { exportOptimizedSvgFile } from '../core/export.ts';
import { renderSvgToPng, type RenderEngine } from '../core/render.ts';
import { composeAnnotatedSvg, parseSvgDocument } from '../core/svg-layers.ts';
import { listDesigns, saveDesignSnapshot } from '../core/workspace.ts';
import { startServer } from '../server/index.ts';
import type { AnnotationPayload } from '../shared/types.ts';

function printHelp(): void {
  console.log(`agent-ink CLI - レイヤー付き SVG 制作・検証・注釈ワークフロー

使い方:
  node src/cli/index.ts <command> [options]

コマンド:
  serve                         Web ビューア＆API サーバを起動
    --host <addr>               待ち受けホスト (既定: 0.0.0.0)
    --port <num>                ポート番号 (既定: 4173)
    --dir <path>                プロジェクトルート (既定: .)

  list [--json]                 designs/ 配下のデザイン一覧を表示

  inspect <svg> [--json]        viewBox・Inkscape 名前空間・レイヤー構造を検証

  render <svg> -o <out.png>     PNG にレンダリング (既定エンジン: resvg)
    --scale <num>               拡大率 (例: 2)
    --width <px>                出力幅 px (scale より優先)
    --bg <color>                背景 (white|cream|dark|transparent|#hex)
    --hide-layers <id1,id2>     非表示にするレイヤー ID
    --only-layers <id1,id2>     表示するレイヤー ID のみ指定
    --annotations <file.json>   赤入れ JSON を重ねて合成 PNG を出力
    --engine <resvg|inkscape>   レンダリングエンジン (既定: resvg)

  export <svg> -o <out.svg>     配布用に SVGO 最適化 (正本上書きは拒否)
    --precision <num>           小数精度 (既定: 2)
    --keep-ids                  ID を維持する

  snapshot <design-id>          現在の source.svg を history/ に保存
    --label <name>              スナップショット名 (省略時は日時)
`);
}

function parseCsvIds(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

async function cmdServe(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      host: { type: 'string', default: '0.0.0.0' },
      port: { type: 'string', default: '4173' },
      dir: { type: 'string', default: '.' },
    },
  });

  const port = Number.parseInt(values.port ?? '4173', 10);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    throw new Error(`不正なポート番号です: ${values.port}`);
  }

  const instance = await startServer({
    rootDir: path.resolve(values.dir ?? '.'),
    host: values.host ?? '0.0.0.0',
    port,
  });

  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function cmdList(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: 'string', default: '.' },
      json: { type: 'boolean', default: false },
    },
  });

  const designs = await listDesigns(path.resolve(values.dir ?? '.'));
  if (values.json) {
    console.log(JSON.stringify(designs, null, 2));
    return;
  }

  if (designs.length === 0) {
    console.log('designs/ にデザインが見つかりませんでした。');
    return;
  }

  for (const d of designs) {
    const historyNames = d.history.map((h) => h.id).join(', ') || 'なし';
    console.log(`- ${d.id} (${d.title})`);
    console.log(`  正本: ${d.sourcePath} | レイヤー: ${d.layerCount} | viewBox: ${d.viewBox.width}x${d.viewBox.height}`);
    console.log(`  履歴: ${historyNames} | 最新注釈: ${d.hasLatestAnnotation ? 'あり' : 'なし'}`);
  }
}

async function cmdInspect(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: 'boolean', default: false },
    },
  });

  const svgPath = positionals[0];
  if (!svgPath) {
    throw new Error('inspect には対象 SVG ファイルのパスが必要です。');
  }

  const svgText = await readFile(path.resolve(svgPath), 'utf8');
  const inspect = parseSvgDocument(svgText);

  if (values.json) {
    console.log(JSON.stringify(inspect, null, 2));
    return;
  }

  console.log(`ファイル: ${svgPath}`);
  console.log(
    `viewBox: ${inspect.viewBox.x} ${inspect.viewBox.y} ${inspect.viewBox.width} ${inspect.viewBox.height}`,
  );
  console.log(
    `サイズ属性: width=${inspect.width ?? '未指定'}, height=${inspect.height ?? '未指定'}`,
  );
  console.log(
    `名前空間: inkscape=${inspect.hasInkscapeNamespace ? 'OK' : 'なし'}, sodipodi=${inspect.hasSodipodiNamespace ? 'OK' : 'なし'}`,
  );
  console.log(`レイヤー (${inspect.layers.length} 件):`);
  for (const layer of inspect.layers) {
    const indent = '  '.repeat(layer.depth + 1);
    const vis = layer.visible ? '表示' : '非表示';
    console.log(`${indent}- ${layer.id} "${layer.label}" [${vis}, 要素 ${layer.elementCount}]`);
  }
  if (inspect.warnings.length > 0) {
    console.log(`警告 (${inspect.warnings.length} 件):`);
    for (const w of inspect.warnings) {
      console.log(`  ! ${w}`);
    }
  } else {
    console.log('警告: なし');
  }
}

async function cmdRender(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      scale: { type: 'string' },
      width: { type: 'string' },
      bg: { type: 'string' },
      'hide-layers': { type: 'string' },
      'only-layers': { type: 'string' },
      annotations: { type: 'string' },
      engine: { type: 'string', default: 'resvg' },
    },
  });

  const svgPath = positionals[0];
  const outputPath = values.output;
  if (!svgPath || !outputPath) {
    throw new Error('render には <svg> と -o <out.png> の指定が必要です。');
  }

  const engine = values.engine === 'inkscape' ? ('inkscape' as RenderEngine) : ('resvg' as RenderEngine);
  const scale = values.scale ? Number.parseFloat(values.scale) : undefined;
  const width = values.width ? Number.parseInt(values.width, 10) : undefined;

  const svgText = await readFile(path.resolve(svgPath), 'utf8');
  const inspect = parseSvgDocument(svgText);

  const visibilityOverrides: Record<string, boolean> = {};
  const onlyLayers = parseCsvIds(values['only-layers']);
  const hideLayers = parseCsvIds(values['hide-layers']);

  if (onlyLayers.length > 0) {
    const allowed = new Set(onlyLayers);
    for (const layer of inspect.layers) {
      visibilityOverrides[layer.id] = allowed.has(layer.id);
    }
  }
  for (const id of hideLayers) {
    visibilityOverrides[id] = false;
  }

  let annotationsPayload: AnnotationPayload | null = null;
  if (values.annotations) {
    const raw = await readFile(path.resolve(values.annotations), 'utf8');
    annotationsPayload = JSON.parse(raw) as AnnotationPayload;
  }

  const mergedOverrides = {
    ...(annotationsPayload?.visibilityOverrides ?? {}),
    ...visibilityOverrides,
  };

  const composed = composeAnnotatedSvg(
    svgText,
    annotationsPayload?.annotations ?? [],
    inspect.viewBox,
    Object.keys(mergedOverrides).length > 0 ? mergedOverrides : undefined,
  );

  const png = await renderSvgToPng(composed, {
    engine,
    scale,
    width,
    background: values.bg ?? annotationsPayload?.background,
  });

  const resolvedOut = path.resolve(outputPath);
  await mkdir(path.dirname(resolvedOut), { recursive: true });
  await writeFile(resolvedOut, png);
  console.log(`PNG を書き出しました: ${outputPath} (${png.byteLength} bytes, engine=${engine})`);
}

async function cmdExport(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      precision: { type: 'string', default: '2' },
      'keep-ids': { type: 'boolean', default: false },
    },
  });

  const svgPath = positionals[0];
  const outputPath = values.output;
  if (!svgPath || !outputPath) {
    throw new Error('export には <svg> と -o <out.svg> の指定が必要です。');
  }

  const precision = Number.parseInt(values.precision ?? '2', 10);
  const stats = await exportOptimizedSvgFile(svgPath, outputPath, {
    precision: Number.isFinite(precision) ? precision : 2,
    keepIds: values['keep-ids'],
  });
  const ratio =
    stats.inputBytes > 0 ? (((stats.inputBytes - stats.outputBytes) / stats.inputBytes) * 100).toFixed(1) : '0.0';
  console.log(
    `最適化 SVG を書き出しました: ${outputPath} (${stats.inputBytes} -> ${stats.outputBytes} bytes, -${ratio}%)`,
  );
}

async function cmdSnapshot(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: '.' },
      label: { type: 'string' },
    },
  });

  const designId = positionals[0];
  if (!designId) {
    throw new Error('snapshot には <design-id> の指定が必要です。');
  }

  const created = await saveDesignSnapshot(path.resolve(values.dir ?? '.'), designId, values.label);
  console.log(`スナップショットを保存しました: ${created.relativePath}`);
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const args = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
  const [command, ...rest] = args;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    printHelp();
    return;
  }

  switch (command) {
    case 'serve':
      await cmdServe(rest);
      break;
    case 'list':
      await cmdList(rest);
      break;
    case 'inspect':
      await cmdInspect(rest);
      break;
    case 'render':
      await cmdRender(rest);
      break;
    case 'export':
      await cmdExport(rest);
      break;
    case 'snapshot':
      await cmdSnapshot(rest);
      break;
    default:
      throw new Error(`未知のコマンドです: "${command}" (--help を確認してください)`);
  }
}

main().catch((error) => {
  console.error(`[agent-ink] エラー: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
