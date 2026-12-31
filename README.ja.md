<p align="center">
  <img src="assets/social-preview.png" alt="agent-baton — タスク途中でAIコーディングエージェントを切り替えても文脈を失わない" width="100%" />
</p>

<h1 align="center">agent-baton</h1>

<p align="center">
  <strong>Claude Code・OpenAI Codex・Antigravity・Cursor・Windsurf 間で文脈を安全に引き継ぐ、ゼロ依存・ローカル完結のセッション・バトンツール。</strong>
</p>

<p align="center">
  <a href="README.md">English README</a> ·
  <a href="#クイックスタート">クイックスタート</a> ·
  <a href="#mcp-サーバー設定agent-baton-mcp">MCPサーバー</a> ·
  <a href="#エージェント横断-skillmd-のインストール">Skill</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

---

<p align="center">
  <img src="assets/relay-card.svg" alt="agent-baton 3ホップセッションリレーカード" width="100%" />
</p>

コーディングエージェントの利用中にレート制限やコンテキスト上限に達したとき、生のチャット履歴をそのまま別エージェントに渡すと数万トークンを浪費するだけでなく、**前のエージェントがすでに試して失敗した袋小路（Dead-End）を次のエージェントがもう一度繰り返す**という問題が起きます。

`agent-baton` は Git の作業状態・検証済みの事実（Facts）・確定した設計判断（Decisions）・**繰り返してはいけない失敗経路（Dead-Ends）**・プロジェクト制約（`AGENTS.md` / `CLAUDE.md`）・次の一手を、**秘密情報マスク済み・トークン予算制御済み・SHA-256 整合性検証付きのカプセル**として `.baton/` にローカル保存します。

---

## 主な特徴

- **優先度ティア型トークン予算アロケータ**: 3〜5万トークンの調査文脈を約1,000トークンのカプセルへ圧縮。予算が厳しい場合でも `Goal / Next Step -> Dead-Ends -> Facts & Decisions -> Touched Files -> Invariants -> Compact Diff` の優先順で重要情報を確実に保持します。
- **秘密情報・ローカルパスの自動スクラブ**: クラウドキー、各種 LLM API キー、GitHub / Stripe / Slack トークン、Bearer ヘッダ、PEM 秘密鍵、パスワード付き DB 接続 URL、`api_key=` / `password=` 代入、端末固有のホームパス（`~/...` に正規化）を保存前に自動マスクします。
- **ライブ Git ドリフト検知 & 改ざん検証**: `agent-baton check` と `agent-baton resume` がカプセル作成後のコミット移動や未コミット編集、SHA-256 チェックサム不一致を即座に検知します（`verifyCommand` を自動実行することは一切ありません）。
- **ゼロ CDN インタラクティブ HTML タイムライン & SVG リレーカード**: 外部通信ゼロ・厳格 XSS エスケープ済みのダークモード HTML ダッシュボード（`--html`）と `860x400` SVG カード（`--svg`）を出力できます。
- **標準 stdio MCP サーバー & 横断 Skill 同梱**: `agent-baton mcp`（NDJSON JSON-RPC 2.0）および各エージェント向け `SKILL.md` インストーラを標準搭載しています。
- **ランタイム依存ゼロ**: Node.js `>= 18.18.0` 標準モジュール（`node:*`）のみで動作します。

---

## クイックスタート

内蔵の 3 ホップリレーデモ（`claude -> codex -> antigravity`）をすぐに試せます：

```bash
npx agent-baton --demo --html baton-timeline.html --svg relay-card.svg
```

### 基本ワークフロー

```bash
# 1. 調査中に判明した袋小路や事実をその場で記録
npx agent-baton dead-end "req.body を JSON.stringify で再直列化しないこと（HMAC 署名が壊れる）"
npx agent-baton fact "並列バースト時に verify.ts の共有バッファが競合することを確認"
npx agent-baton decision "リクエスト単位の createHmac と署名検証後のアトミック nonce 予約を採用"

# 2. エージェント切り替え前にトークン予算付きカプセルへパック
npx agent-baton pack \
  --from claude \
  --to codex \
  --goal "並列 Webhook バースト時の 401 署名検証レースを解消する" \
  --next "compareAndReserveNonce の実装と並列テスト 6 件の追加" \
  --verify "npm test" \
  --budget 1200 \
  --clear-journal

# 3. 受け取り側エージェントでドリフトを確認して再開プロンプトを取得
npx agent-baton check
npx agent-baton resume --to codex --copy

# 4. リレー履歴をインタラクティブ HTML として出力
npx agent-baton history --html baton-timeline.html
```

---

## MCP サーバー設定（`agent-baton mcp`）

Claude Code・Codex・Cursor・Antigravity の MCP 設定に以下を追加するだけで、エージェント自身が自律的にバトンの記録・パック・再開を行えます：

```json
{
  "mcpServers": {
    "agent-baton": {
      "command": "npx",
      "args": ["-y", "agent-baton", "mcp"]
    }
  }
}
```

OpenAI Codex CLI（`~/.codex/config.toml`）の場合：

```toml
[mcp_servers.agent-baton]
command = "npx"
args = ["-y", "agent-baton", "mcp"]
```

公開される MCP ツール：
- `baton_log`: `fact` / `decision` / `dead_end` / `todo` を秘密情報マスクの上 `.baton/journal.jsonl` に記録
- `baton_pack`: Git スナップショット・ジャーナル・制約をトークン予算内で `.baton/latest.{json,md}` に保存
- `baton_resume`: 対象エージェント向けに最適化された再開プロンプトとライブ Git ドリフト診断を取得
- `baton_history`: `.baton/runs/` 内のマルチホップ履歴一覧を取得

---

## エージェント横断 `SKILL.md` のインストール

```bash
npx agent-baton skill --install claude
npx agent-baton skill --install codex
npx agent-baton skill --install antigravity
npx agent-baton skill --install cursor
```

（ユーザーホーム配下へ導入する場合は `--global` を付与します。）

## 関連ゼロ依存ツール（4部作）

- **[`ctx-xray`](https://github.com/amu815/ctx-xray)** — 開始前：`AGENTS.md` / `CLAUDE.md` / Skills / Hooks / `.mcp.json` のトークン税・設定矛盾・ステルスUnicode注入を診断
- **[`mcp-sieve`](https://github.com/amu815/mcp-sieve)** — 実行中：遅延ロード MCP ゲートウェイでスキーマ消費を最大 99% 削減＆ランタイム保護
- **`agent-baton`** — モデル・セッション切替時：検証済み事実・失敗経路（Dead-Ends）・Git状態を秘密情報マスク済みカプセルで引き継ぎ
- **[`diff-radar`](https://github.com/amu815/diff-radar)** — コミット・マージ前：巨大 diff / AI生成PRをリスク順でローカル高速レビュー

## ライセンス

[MIT](./LICENSE) © [amu815](https://github.com/amu815)
