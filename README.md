# agent-ink

AI エージェントと一緒にグラフィックデザインを作るための、**再現可能・レイヤー付き・ベクターベース・ヘッドレス** な制作ツールです。

Figma や Illustrator のような人間向け GUI のオーバーヘッドを避け、UI の飾り（枠・リボン・バッジ・アイコン）や派手な演出文字などの制作、および実装前の人間×AI の認識合わせに使います。

## 特徴

1. **正本は Inkscape 互換のレイヤー付き SVG**
   - `<g id="..." inkscape:groupmode="layer" inkscape:label="...">` 構造で管理します。
   - 普段は AI / CLI / コードで編集し、必要なら人間がそのまま Inkscape で開いて編集できます。
   - `svgo` の最適化は配布用ビルド（`export` コマンド）のみに限定し、正本の上書きを拒否します。
2. **軽量 Web ビューア（iPad / PC 両対応・Tailscale 想定）**
   - レイヤー一覧（表示 / 非表示・Solo・ハイライト枠）
   - 背景切替（透過市松・白・クリーム・暗色）
   - Before / After 比較（並列表示およびスライダー比較、`<defs>` ID 衝突回避付き）
   - パン / ズーム（ホイール・2 本指ピンチ）
   - SVG ファイル更新時の SSE ライブリロード
3. **「紙に印刷して赤ペン」体験の校正紙ビューア**
   - 机の上に置いた **余白付き校正紙**（白紙 / クリーム紙 / 暗色シート・四隅トンボ付き）に正本 SVG を表示し、デザインの上にも外側の余白にもシームレスに書き込めます。
   - **番号バッジなし**の自然な赤ペン（＋半透明マーカー・なぞって消す消しゴム・枠・ピン）、`getCoalescedEvents` と差分 `<g>` 更新による滑らかな追従。
   - Pointer Events でペン入力（書き込み）と指操作（移動・ピンチズーム）を分離（既定で **Pencil 専用モード ON**、スタイラス消しゴムボタンにも対応）。
   - キーボード不要で、ヘッダーの **「AI に渡す」** 1 タップで以下を生成：
     1. 余白の手書き文字・矢印まで丸ごと入った **校正紙 PNG**（`@resvg/resvg-js`）
     2. `viewBox` 基準の座標・余白領域・重なるレイヤー名・要素 ID を含む **構造化データ（JSON / Markdown）**
4. **ヘッドレス運用 CLI**
   - Node.js 26 のネイティブ TypeScript 実行を使い、サーバ・CLI はビルド不要で高速動作します。
   - 将来の Inkscape CLI 連携用フック（`--engine inkscape`）を備えています。

## 技術構成

- **ランタイム**: Node.js 26+（type stripping で `src/cli`・`src/server`・`src/core` を直接実行）
- **パッケージ管理**: `pnpm`
- **Web ビューア**: TypeScript + Vite（フレームワークなしの軽量構成）
- **SVG 解析 / レンダリング / 最適化**: `fast-xml-parser` / `@resvg/resvg-js` / `svgo`

## クイックスタート

```bash
# 依存インストール
pnpm install

# ビューアのビルド
pnpm run build

# サーバ起動（0.0.0.0:4173 で待ち受け、Tailscale IPv4 も表示）
pnpm run serve
```

ブラウザまたは Tailscale 経由の iPad Safari で、起動ログに表示された URL（例: `http://100.x.x.x:4173`）を開きます。

### 開発モード（ビューア HMR 付き）

```bash
# ターミナル 1: API & ライブリロードサーバ (:4174)
pnpm run dev:server

# ターミナル 2: Vite 開発サーバ (:5173, /api を :4174 にプロキシ)
pnpm run dev:viewer
```

## CLI コマンド一覧

`pnpm run ink -- <command>` または `node src/cli/index.ts <command>` で実行します。

```bash
# デザイン一覧
pnpm run ink -- list [--json]

# SVG の viewBox・Inkscape 名前空間・レイヤー構造・警告を検証
pnpm run ink -- inspect designs/level-up-badge/source.svg [--json]

# PNG レンダリング（既定エンジン: resvg、assets/fonts/ を自動ロード）
pnpm run ink -- render designs/dai-shori-banner/source.svg -o exports/preview.png
pnpm run ink -- render designs/level-up-badge/source.svg -o exports/preview-2x.png --scale 2 --bg dark
pnpm run ink -- render designs/level-up-badge/source.svg -o exports/only-title.png --only-layers layer-typography
pnpm run ink -- render designs/level-up-badge/source.svg -o exports/with-notes.png --annotations annotations/level-up-badge/latest.json
pnpm run ink -- render designs/level-up-badge/source.svg -o exports/custom-font.png --font-files ./path/to/font.ttf

# Google Fonts ローカル TTF キャッシュ管理
pnpm run ink -- fonts list [--json]
pnpm run ink -- fonts sync [--force]
pnpm run ink -- fonts add "Reggae One" --weights 400 [--design dai-shori-banner]
pnpm run ink -- fonts install-local   # Inkscape 等向けに ~/.local/share/fonts/agent-ink/ へ配置

# 配布用 SVG 最適化（正本と同じパスを指定するとエラーで拒否）
pnpm run ink -- export designs/level-up-badge/source.svg -o exports/level-up-badge.min.svg [--precision 2] [--keep-ids]

# 現行 source.svg を history/ にスナップショット保存（Before/After 比較用）
pnpm run ink -- snapshot level-up-badge --label v2
```

## Google Fonts 連携（ローカル TTF キャッシュ）

単なる `<link>` 読み込みでは `@resvg/resvg-js` にフォントが効かず、iPad ブラウザと文字幅がズレてしまいます。
`agent-ink` では、宣言ファイル（`fonts.json` および各 `designs/<id>/design.json` の `fonts`）をもとに Google Fonts CSS2 API から **フル TTF** を `assets/fonts/` にキャッシュし（git 管理外）、以下で同じファイルを共有します。

- `@resvg/resvg-js`（CLI `render` / 赤入れ合成 PNG）: `assets/fonts/*.{ttf,otf}` を自動ロード
- Web ビューア: `/api/fonts.css`（`@font-face`）で同じローカル TTF を配信（オフライン / Tailscale 環境でも安定）
- ビューア左パネルの「**Google Fonts 同期**」ボタン、または `pnpm run ink -- fonts sync` でいつでも同期可能
- Inkscape で直接開いて同じフォントを使いたい場合は `pnpm run ink -- fonts install-local` で `~/.local/share/fonts/agent-ink/` に配置可能

## ディレクトリ構成

```text
agent-ink/
├── fonts.json                    # ワークスペース共通の Google Fonts 宣言
├── assets/
│   └── fonts/                    # 取得済み TTF キャッシュ（git 管理外）
├── designs/
│   ├── dai-shori-banner/         # 日本語演出文字サンプル（Dela Gothic One / Noto Sans JP）
│   └── level-up-badge/           # 英語演出文字＆飾り枠サンプル
│       ├── design.json           # タイトル・説明・既定背景・fonts 宣言
│       ├── source.svg            # 正本（Inkscape 互換レイヤー付き SVG）
│       └── history/
│           └── v1-draft.svg      # Before 比較用スナップショット
├── annotations/                  # 書き出した赤入れ（git 管理外）
│   └── <design-id>/
│       ├── latest.{png,json,md}
│       └── <YYYYMMDD-HHmmss>/
├── exports/                      # PNG プレビュー・配布用 SVG（git 管理外）
├── src/
│   ├── shared/                   # ビューア・サーバ・CLI 共通の型・注釈 SVG/MD 生成
│   ├── core/                     # SVG 解析・非破壊変換・resvg 描画・SVGO 出力・ワークスペース管理
│   ├── server/                   # HTTP サーバ・API・SSE ファイル監視
│   ├── cli/                      # ヘッドレス CLI
│   └── viewer/                   # 軽量 Web ビューア（パン/ズーム・比較・赤入れ）
├── tests/                        # node:test 単体テスト
├── AGENTS.md                     # AI エージェント向け運用ルール
├── README.md
├── biome.json                    # Biome Linter / Formatter 設定
├── package.json
├── tsconfig.json
└── vite.config.ts
```

## iPad + Apple Pencil 赤入れ〜AI 修正ワークフロー

1. 編集前にスナップショットを保存する（`pnpm run ink -- snapshot <design-id> --label before-edit`）
2. iPad でビューアを開き、**Pencil 専用** ON のまま Apple Pencil で赤入れ（ペン / 枠囲み / ピン）してメモを入力する
3. 右パネルの「**合成 PNG & JSON/MD を書き出し**」を押す
4. `annotations/<design-id>/latest.png` と `latest.md` / `latest.json` が生成されるので、AI に確認・修正を依頼する（**Markdown コピー**ボタンで貼り付けも可）
5. AI が `source.svg` を更新すると、ビューアがライブリロードされ、**スライダー比較 / 並列比較** で Before/After を確認できる

## 検証コマンド

```bash
pnpm run lint        # Biome Linter（TypeScript 実装ルールの機械検証）
pnpm run lint:fix    # 自動修正可能な lint 指摘を修正
pnpm run typecheck   # TypeScript 型チェック
pnpm run build       # Web ビューア本番ビルド
pnpm test            # 単体テスト（core / fonts / lint）

# 上記 4 つを一括実行
pnpm run check
```

## 残課題・今後の拡張案

- Inkscape CLI 連携による PDF / EPS / パスアウトライン化書き出し
- 注釈のレイヤー別フィルタ表示・複数回の赤入れ履歴切替 UI
- Web ビューア上での Before/After 差分ハイライトモード
- iPad での複数回 Undo 永続化（LocalStorage 下書き保存）
- 配布用 `export` 時のテキスト → `<path>` アウトライン化オプション
