<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/hero-en-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="../assets/hero-en.svg" />
  <img alt="dsh-workflow" src="../assets/hero-en.svg" width="100%" />
</picture>
<p>
  <a href="../../LICENSE"><img alt="License Apache-2.0" src="https://img.shields.io/badge/license-Apache_2.0-3A7BE0?style=flat-square&labelColor=24292F" /></a>
  <a href="../../package.json"><img alt="Node >=24" src="https://img.shields.io/badge/node-%E2%89%A524-3A7BE0?style=flat-square&labelColor=24292F&logo=node.js&logoColor=white" /></a>
  <a href="../../package.json"><img alt="DSH 0.2.x" src="https://img.shields.io/badge/dsh-0.2.x-3A7BE0?style=flat-square&labelColor=24292F" /></a>
  <a href="../../src/driver/dsh.ts"><img alt="TypeScript 5.9" src="https://img.shields.io/badge/typescript-5.9-3A7BE0?style=flat-square&labelColor=24292F&logo=typescript&logoColor=white" /></a>
  <a href="../../src/host/service.ts"><img alt="SQLite WAL" src="https://img.shields.io/badge/sqlite-WAL-3A7BE0?style=flat-square&labelColor=24292F&logo=sqlite&logoColor=white" /></a>
</p>
<p>
  <img alt="DeepSeek Harness" src="../assets/logo-dsh.png" width="22" height="22" align="absmiddle" />
  &nbsp;<strong>DeepSeek Harness</strong>
</p>
<p>
  <a href="../../README.md">简体中文</a> ·
  <a href="README.en.md">English</a> ·
  <strong>日本語</strong> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt.md">Português</a> ·
  <a href="README.ru.md">Русский</a>
</p>
<p>
  <a href="#アーキテクチャ">01 アーキテクチャ</a> &nbsp;&nbsp;
  <a href="#インストールと使い方">02 インストール</a> &nbsp;&nbsp;
  <a href="#機能と-ui">03 機能と UI</a> &nbsp;&nbsp;
  <a href="#プラグイン連携">04 プラグイン連携</a> &nbsp;&nbsp;
  <a href="#リポジトリ構成">05 リポジトリ構成</a> &nbsp;&nbsp;
</p>
</div>

**DeepSeek Harness (DSH)** 向けの**型安全・永続化対応マルチエージェント動的ワークフロープラグイン**です。チャットから `/workflow` と内蔵 `dynamic-workflows` スキルを使って厳格な TypeScript 編成スクリプトを作成でき、サブエージェント並列ファンアウト、`channel()` ストリーミングパイプライン、実行前確認カード、リアルタイム段階タイムライン、構造化成果物、ネイティブ設定統合を提供します。

<p align="center">
  <img alt="動的ワークフロー UI プレビュー" src="../../docs/preview.svg" width="100%" />
</p>

> **設計方針とクレジット**：ワークフローは**会話ごとにオンデマンドで作成する一時的な編成**として設計されており、独立した左サイドバー画面を増やさず、設定もクライアントのネイティブ「設定」に統合されます（公式 Agent Teams への依存なし）。基盤コンパイラおよびランタイムは ZCode 動的ワークフローを適合しています。詳細は [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) および [LICENSE](../../LICENSE) を参照してください。

<img alt="01" src="../assets/route-01.svg" width="100%" />

## アーキテクチャ

| レイヤー | 主要コンポーネント | 役割 |
| --- | --- | --- |
| **編成入口** | `/workflow` コマンド + `dynamic-workflows` スキル | サブエージェント構成の設計と厳格な TypeScript スクリプト作成を誘導（インラインまたは `.dsh/workflow-drafts/`） |
| **コンパイラ＆実行系** | `vendor/zcode` + `src/driver/dsh.ts` | TypeScript 5.9 で `agent()`・`phase()`・`channel()`・`future()`・`hole()`・`files`/`git`/`world.run`・`artifact.*` を静的検証し、並列ガバナー制御下で実行 |
| **永続ジャーナル** | SQLite WAL（`~/.dsh/dsh-workflow/journal.sqlite`） | 段階・ノード・成果物・質問・留白を記録し、再起動復元・キャッシュ再利用修正（`AmendWorkflow`）・再開（`ResumeWorkflowRun`）に対応 |
| **ネイティブ UI** | チャットカード + 入力欄上部タイムラインドック + 右詳細タブ + ネイティブ設定 | 画面遷移なしでトポロジ確認、横スクロールタイムライン閲覧、モデル・並列数・サンドボックス権限の即時調整が可能 |

<img alt="02" src="../assets/route-02.svg" width="100%" />

## インストールと使い方

### 動作要件

| 依存項目 | 要件 | 補足 |
| --- | --- | --- |
| <img alt="DSH" src="../assets/logo-dsh.png" width="16" height="16" align="absmiddle" /> DeepSeek Harness | `>= 0.2.2-rc.1 < 0.3.0` | CLI・Web・Desktop クライアント対応 |
| Node.js | `>= 24.0.0` | 組み込み `node:sqlite` および ESM を使用 |
| [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat)（推奨・任意） | `>= 0.1.0` | サブエージェントをクリックすると右サイドバーにネイティブ読み取り専用会話タブで履歴を表示 |

### プラグインの導入

[Releases](https://github.com/DDNdles/dsh-workflow/releases) から最新の `dsh-workflow-0.1.6.tgz` をダウンロードするか、ソースからビルドします：

```bash
git clone https://github.com/DDNdles/dsh-workflow.git
cd dsh-workflow
npm install
node scripts/verify.mjs
npm pack --pack-destination ~/.dsh/plugin-cache
```

**方法 1：CLI / Web プロファイル**

```bash
dsh plugin --profile web add ~/.dsh/plugin-cache/dsh-workflow-0.1.6.tgz
node scripts/verify-profile.mjs --profile web
```

**方法 2：Desktop クライアント**

**設定 → プラグイン → ファイルからインストール** で `.tgz` を選択するか、同梱 CLI でインストールしてクライアントを再起動します：

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$env:USERPROFILE\.dsh\plugin-cache\dsh-workflow-0.1.6.tgz"
node scripts/verify-profile.mjs --profile desktop
```

再起動後：
1. **設定 → 動的ワークフロー** でトリガー方式・確認ポリシー・既定サンドボックス権限・既定モデルを設定できます（既定ではメイン会話に追従）。
2. 任意の会話で `/workflow <タスク内容>` を入力し、段階構成とモデル/並列数を確認して承認すると実行が開始されます。

<img alt="03" src="../assets/route-03.svg" width="100%" />

## 機能と UI

| 画面 / 機能 | 表示場所 | 詳細 |
| --- | --- | --- |
| **実行前確認カード** | チャット内 | コンパイル済み段階・サブエージェント構成を表示し、起動前にモデル・サンドボックス権限・最大並列数の変更や修正指示が可能 |
| **段階リストカード（Spine）** | チャット内 | ベクター状態ランプ・連続縦レール・右揃えクジラバッジで進捗を表示し、展開して各サブエージェント会話へ直接移動 |
| **コンパクトタイムラインドック** | 入力欄の上部 | DSH ネイティブのタスク枠と統一された外観で、展開すると横スクロール可能なリアルタイム段階グラフを表示 |
| **実行詳細タブ** | 右サイドバー | 横タイムライン / リスト切替、モデル・権限・並列数のライブ変更、ステップ/イベント/成果物/ソース閲覧、質問応答と `hole()` 補完に対応 |
| **6 種類の構造化成果物** | 詳細 → 成果物 | `file`・`markdown`・`chart`・`table`・`metrics`・`board` に対応（1 実行あたり最大 32 ID・16 版、インライン表示とダウンロード可） |
| **オンデマンドモデル照会** | `ListModels` / `WorkflowModels` + 設定 | 利用可能モデル一覧を事前にコンテキストへ注入せず、読み取り専用の `ListModels` でライブ構成・推論強度・`[current]`・ユーザーメモを必要時に取得し、`WorkflowModels` や設定から選好を更新 |

<img alt="04" src="../assets/route-04.svg" width="100%" />

## プラグイン連携

`dsh-workflow` は [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) と**ハード依存なしの疎結合**で連携します：

- **導入済みの場合**：任意のサブエージェントをクリックすると `globalThis.__DSH_SIDEBAR_CHAT__.openSession({ sessionId, parentSessionId, title, mode: 'unknown' })` を呼び出し、入力欄のないネイティブ読み取り専用タブで全履歴を開きます。
- **未導入の場合**：サブエージェント項目はクリック不可の表示専用となり、その他のコア機能はすべて正常に動作します。

<img alt="05" src="../assets/route-05.svg" width="100%" />

## リポジトリ構成

```text
dsh-workflow/
├── src/
│   ├── client/                   # UI：チャットカード・入力欄ドック・Spine/Timeline・詳細・モデル選択・設定
│   ├── core/                     # 並列数計算・コアヘルパー
│   ├── driver/                   # DSH サブエージェントドライバ・並列ガバナー・イベント橋渡し
│   └── host/                     # Cordis エントリ・10 個のモデルツール（ListModels / WorkflowModels 含む）・承認ポリシー・SQLite ジャーナル
├── vendor/zcode/                 # 動的ワークフローコンパイラ・ランタイム・表示モデル
├── skills/dynamic-workflows/     # 内蔵ワークフロー作成仕様 SKILL.md
├── locale/                       # DSH 公式 8 言語ロケール（zh / en / ja / de / es / fr / pt / ru）
├── docs/                         # プラグイン詳細ページとプレビュー SVG
├── specs/parity.json             # ツール契約・予算・状態列挙のスナップショット
├── scripts/                      # build / verify / check-parity / install-profile / verify-profile
└── tests/                        # 20 テストスイート（509 件の単体・結合テスト）
```

<details>
<summary>10 個のモデル向けツール一覧を表示</summary>

| ツール名 | 用途 |
| --- | --- |
| `CreateWorkflow` | インライン `script` またはドラフト `path` を TypeScript 検証・確認後にバックグラウンド実行 |
| `AmendWorkflow` | 既存 `run_id` を修正しつつ変更のないアクター結果をキャッシュ再利用；`max_concurrency` のみの場合はライブ調整 |
| `FillWorkflowHole` | 待機中の `hole()` へ TypeScript 実装を差し込んで実行を再開 |
| `GetWorkflowRun` | 実行サマリー・トークン消費・段階・サブエージェント・質問・留白・成果物・結果を返却 |
| `ListWorkflowRuns` | 現在のワークスペースにおける会話横断のワークフロー実行履歴を一覧表示 |
| `ResumeWorkflowRun` | 停止済み（非 `superseded`）ワークフロー実行を再開 |
| `ResolveWorkflowQuestion` | サブエージェントからの `escalate` 質問へセッション横断で回答 |
| `EvalWorkflowSnippet` | エージェントを使わない検証スニペットを同期実行 |
| `ListModels` | ZCode 準拠の引数なし読み取り専用モデル照会：コンテキストへ事前注入せず、ライブ設定済みモデル・`reasoningLevels`・`contextWindow`・`[current]`・ユーザーメモをオンデマンド取得 |
| `WorkflowModels` | ユーザー定義のルーティング指針（`routing_guide`）とモデル別メモ（`model_notes`）を保存・更新、またはプロバイダー絞り込み一覧を取得 |

</details>
