# AGENTS.md — Threads Auto Post Bot (v2)

## Goal
`rakuten-deals-daily`（楽天お得・高コスパ日用品＆実用ファッション速報）向け Threads 自動投稿＆PDCA ボット。
**非アフィリエイト 70%（朝 `engagement` / 昼 `value`：文章のみ）：アフィリエイト 30%（夜 `affiliate`：表紙1枚カード＋遅延リプ）** で運用する。

## Directory Layout
- `config/` — ジャンル定義 (`niche.json`)・楽天セールカレンダー (`sale_calendar.json`)
- `src/cli.js` — CLI エントリポイント（`post` / `learn` / `insights` / `analyze` / `dry-run`）
- `src/core/` — 設定 (`config.js`)・JST時刻 (`time.js`)・JSON永続化 (`store.js`)
- `src/clients/` — 楽天検索 API (`rakuten.js`)・Threads Graph API (`threads.js`)
- `src/content/` — セール判定 (`events.js`)・選定 (`scoring.js`)・ガードレール (`guardrails.js`)・生成 (`generate.js`)・PNGカード (`cards.js`)
- `src/pipeline/` — 比率/頻度制御 (`schedule.js`)・投稿オーケストレーション (`post.js`)
- `src/pdca/` — インサイト収集 (`insights.js`)・サンプルゲート分析 (`analyze.js`)
- `cloudflare-worker/` — 定刻起動用 Cloudflare Workers Cron (`src/index.js`, `wrangler.toml`)
- `data/` — 実行時状態 JSON（`version: 2`）
- `docs/` — Meta 審査用静的ページ（`index.html`, `privacy.html`, `terms.html`, `deletion.html`, `style.css`, `app-icon.png`）およびカード画像公開先 (`docs/cards/`)
- `tests/` — `node:test` 単体テスト

## Absolute Prohibitions
1. **NEVER modify or delete Meta review files in `docs/`** (`app-icon.png`, `deletion.html`, `index.html`, `privacy.html`, `style.css`, `terms.html`). Generated PNGs go only to `docs/cards/`.
2. **NEVER delete or break `data/` state schemas** or `cloudflare-worker/` ↔ `.github/workflows/threads-bot.yml` cron contracts.
3. **NEVER allow non-Rakuten affiliate URLs or embed Rakuten product images into cards.** Links must be `hb.afl.rakuten.co.jp` or `a.r10.to`.
4. **NEVER fabricate first-person ownership/usage** or spam hashtags (`#PR` and single `allowedTopicTags` only).
5. **NEVER commit secrets** (`.env`, tokens, API keys).

## Commands & Git Config
```sh
npm test                                  # 全単体テスト
node src/cli.js dry-run --slot all --mock # モック E2E 検証
npm run bot:post                          # 投稿パイプライン実行
npm run bot:learn                         # インサイト収集 + 分析
```
コミット前のローカル Git ユーザー設定:
```sh
git config --local user.name "owaso30"
git config --local user.email "109898108+owaso30@users.noreply.github.com"
```

## Conventions
- Node.js >= 22 ESM (`"type": "module"`), オフラインテスト可能な DI 設計、日時はすべて **JST (UTC+9)**。
