# AGENTS.md — AI エージェント向け運用ルール

このリポジトリ（`agent-ink`）で SVG デザイン制作・編集・ツール改修を行う AI エージェントは、以下のルールを必ず守ること。

## 1. 正本 SVG のルール（最重要）

- デザインの正本は `designs/<design-id>/source.svg` とする。
- ルート `<svg>` には以下の名前空間と属性を必ず維持する:
  - `xmlns="http://www.w3.org/2000/svg"`
  - `xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"`
  - `xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"`
  - 明確な `viewBox`・`width`・`height`
- 意味のあるレイヤーは必ず `<g id="..." inkscape:groupmode="layer" inkscape:label="...">` 形式で分離し、主要パーツには重複しない `id` を付ける。
- **正本に `svgo` をかけてはならない**。`inkscape:*` / `sodipodi:*` 属性やレイヤー構造、可読性のある ID が失われる。`svgo` は `pnpm run ink -- export <src> -o <dist>` で配布用の別ファイルに出力する場合のみ使用する。

## 2. 編集・確認の基本手順

1. **編集前にスナップショット保存**: 大きな変更の前には必ず `history/` へ退避する。
   ```bash
   pnpm run ink -- snapshot <design-id> --label vX-before-change
   ```
2. **構造チェック**: 編集後に `inspect` を実行し、レイヤー数と警告 0 件を確認する。
   ```bash
   pnpm run ink -- inspect designs/<design-id>/source.svg
   ```
3. **PNG レンダリングによる視覚確認**: 必ず `@resvg/resvg-js` で PNG に描き出し、画像として確認する。
   ```bash
   pnpm run ink -- render designs/<design-id>/source.svg -o exports/check.png --bg dark
   ```
4. **不要な一時ファイルの掃除**: 確認用の `exports/check*.png` はコミットしない（`.gitignore` 対象）。

## 3. 赤入れフィードバック（校正紙）の読み方

人間が Web ビューアで赤入れを書き出すと、以下に最新出力が保存される:

- `annotations/<design-id>/latest.png` — **余白付き校正紙＋赤ペン手書きの合成画像**（最初にこれを必ず目視確認する。デザイン外の余白に書かれた手書き文字・矢印もここに入っている）
- `annotations/<design-id>/latest.md` — 余白コメントの有無・色別/レイヤー別サマリー・構造化一覧
- `annotations/<design-id>/latest.json` — `viewBox` 基準の厳密座標（余白は負値や `width`/`height` 超過）・重なるレイヤー ID / ラベル・要素 ID・色・紙テーマ・余白サイズ

### 色コードの意味

- **赤 (`red`)**: 要修正・位置ズレ
- **青 (`blue`)**: 確認・質問・提案
- **緑 (`green`)**: OK・維持したい良い点
- **黄 (`amber`)**: バランス・装飾・配色調整

修正時は `overlappingLayers` と `overlappingElements` を手がかりに対象 `<g>` と要素を特定し、不要なレイヤーや良い点（緑）を壊さないよう最小限の差分で `source.svg` を更新する。

## 4. `resvg` 互換性・フォント注意

- `<foreignObject>` や HTML/CSS の `filter` / `backdrop-filter` は使わず、標準 SVG 要素・グラデーション・`feDropShadow` / `feGaussianBlur` のみを使う。
- 日本語・装飾フォントは `fonts.json` または `designs/<design-id>/design.json` の `fonts` 配列に宣言し、`pnpm run ink -- fonts sync` で `assets/fonts/` にローカル TTF をキャッシュする（`render` と赤入れ合成 PNG が自動ロードし、ビューアは `/api/fonts.css` で同じ TTF を配信する）。
- **`font-weight` は取得したウェイトに厳密一致させること**。たとえば `Dela Gothic One` は `400` のみ存在するため、SVG 側で `font-weight="900"` を指定すると `resvg` が別フォントにフォールバックする場合がある（必ず `font-weight="400"` とする）。
- ダウンロード済み `.ttf` / `.otf` および `assets/fonts/manifest.json` は `.gitignore` 対象でありコミットしない。

## 5. TypeScript 実装ルール（ツール本体の改修時）

- `src/cli`・`src/server`・`src/core` は Node.js 26 のネイティブ TypeScript 実行（type stripping）で動作する。
- 以下は `biome.json`（Biome Linter）および `tsconfig.json` で機械的に検証される:
  - 相対 import には必ず `.ts` 拡張子を付ける（拡張子省略・`.js`/`.mjs` 指定は `useImportExtensions` / `noRestrictedImports` でエラー）
  - 型のみの import には `import type` を使う（`useImportType` + `verbatimModuleSyntax: true`）
  - `enum` / `namespace` / parameter properties を使わない（`noEnum` / `noNamespace` / `noParameterProperties` + `erasableSyntaxOnly: true`）
  - Node 組み込みモジュールには `node:` プレフィックスを付ける（`useNodejsImportProtocol`）
- 改修後は必ず以下 4 コマンド（または一括の `pnpm run check`）を通す:
  ```bash
  pnpm run lint
  pnpm run typecheck
  pnpm run build
  pnpm test
  # または一括実行:
  pnpm run check
  ```
