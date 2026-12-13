# ARCHITECTURE.md — Threads Auto Post Bot (v2)

## 1. システム全体構成

Cloudflare Workers Cron Triggers（定刻主系）または GitHub Actions `on.schedule`（フォールバック）が `.github/workflows/threads-bot.yml` を起動し、`node src/cli.js` を経由して投稿パイプラインまたは PDCA 分析を実行する。

```text
Cloudflare Worker (Cron) ──workflow_dispatch──▶ GitHub Actions (threads-bot.yml)
GitHub Actions (Fallback Cron) ───────────────▶   │
                                                  ▼
                                            node src/cli.js
                                     ┌────────────┴────────────┐
                                     ▼                         ▼
                             post / dry-run              learn / insights / analyze
                           (src/pipeline/post.js)        (src/pdca/insights.js, analyze.js)
```

## 2. 定期スケジュール（UTC / JST）

| Cron (UTC) | JST | Dispatch Inputs | 動作 |
| --- | --- | --- | --- |
| `0 22 * * *` | 07:00 | `{ command: "learn" }` | 保留リプ再送 → インサイト収集 → Playbook 更新 |
| `30 22 * * *` | 07:30 | `{ command: "post", slot: "auto" }` | JST 06–10 時帯 → `engagement` |
| `15 3 * * *` | 12:15 | `{ command: "post", slot: "auto" }` | JST 11–16 時帯 → `value` |
| `15 11 * * *` | 20:15 | `{ command: "post", slot: "auto" }` | JST 17–23 時帯 → `affiliate`（非イベント日の比率超過時は `value` へ自動切替） |

遅延発火しても `slot=auto` が実行時刻の JST 時間帯からスロットを再解決し、`decidePostAction()` が日次上限・既投稿スロット・最短間隔（2.5h）を判定して二重投稿を防止する。

## 3. モジュール責務と依存関係

### `src/cli.js`
- 引数パース（`post`, `learn`, `insights`, `analyze`, `dry-run`, `--slot`, `--force`, `--dry-run`, `--mock`, `--out`）。
- API キー未設定時や `--mock` 指定時は自動でモッククライアントへ切り替えて E2E 検証を実行可能。

### `src/core/`
- `config.js`: 定数（`MAX_POST_LEN=500`, `MAX_DAILY_POSTS=3`, `MIN_POST_INTERVAL_HOURS=2.5`, `AFFILIATE_RATIO_CAP=0.35`, `OWN_POSTS_MAX=500` 等）および `loadNicheConfig` / `loadSaleCalendar`。
- `time.js`: UTC 環境でも常に JST (UTC+9) で計算するカレンダー／曜日／経過時間ヘルパー。
- `store.js`: `data/*.json`（`version: 2`）の非同期読み書き。

### `src/clients/`
- `rakuten.js`: 楽天市場検索 API（`accessKey` 有無で v2026 / v2022 自動切替、HTTP 429 リトライ）、商品正規化、正規楽天アフィリエイト URL 検証（`hb.afl.rakuten.co.jp` / `a.r10.to` のみ許可）。
- `threads.js`: Threads Graph API v1.0 クライアント。コンテナ作成 → `FINISHED` ポーリング → 公開、画像 URL 事前疎通確認（HEAD / Range GET）、CAROUSEL / IMAGE / TEXT 自動フォールバック、遅延リプライ、メディア/アカウントインサイト取得。

### `src/content/`
- `events.js`: `config/sale_calendar.json` と JST 日付から固定イベント（1日・5と0の日・18日）と大型セール期間を判定し、推奨切り口と季節キーワードを返す。
- `scoring.js`: ハードカットオフ（レビュー 50 件以上・★4.2 以上・価格帯・14 日商品重複・直近 2 件ショップ重複排除）と 0〜100 点スコアリング（`priceBand:20`, `reviews:25`, `dealValue:30`, `commission:15`, `seasonEvent:10`）。
- `guardrails.js`: `#PR` 以外のハッシュタグ除去、文字数/許可 `topicTag`/NG フレーズ/虚偽体験フレーズ/JST 曜日整合性、直近 15 件の 2-gram Jaccard 類似度（`<0.45`）と先頭 15 字一致チェック、スロット別ルール（`engagement` / `value` の丁寧口調・`closingTone` に応じた末尾 1 問または問いかけ禁止・空行、`affiliate` の URL 分離・末尾 `#PR`・数字必須）を検証。
- `generate.js`: `gpt-5.4-mini` JSON モードで下書きを生成し、朝・昼スロットでは文末トーン（`question` 約25% / `statement` 約75%）を抽選してプロンプトとガードレールを切り替える。ガードレール違反や `findUnsupportedNumbers`（商品実データにない捏造数値）を検出した場合はエラーフィードバック付きで自動リトライ（`engagement` 最大 5 回、他最大 3 回）。`affiliate` のみ表紙 1 枚スライド（`type: "cover"`）を構築。
- `cards.js`: `@resvg/resvg-js` により 1080×1350 (4:5) の文字完結ポップチラシ風 PNG を生成（外部商品画像は埋め込まない）。`docs/cards/` に出力し、`YYYYMMDD-*.png` かつ 14 日超のファイルのみを削除清掃する。

### `src/pipeline/`
- `schedule.js`: `resolveSlot()` と `decidePostAction()` による 70:30 比率制御（直近 7 日のアフィリ比率 `>= 0.35` または前日アフィリ実績があり非イベント日なら `affiliate` → `value` へ切替）。
- `post.js`: 保留リプライ回収 → スロット判定 → 商品選定 → 下書き生成 → カードレンダリング → Git push / URL 解決 → Threads 公開 → 遅延リプライ送信（失敗時は `pending_replies.json` へ退避）→ `own_posts.json` 保存を一貫実行。

### `src/pdca/`
- `insights.js`: 投稿後 30 分〜14 日のメトリクスを収集し、自己リプライ数を差し引いた `organicReplies` と重み付き `engagementScore`（`organicReplies*5 + quotes*4 + reposts*3 + shares*3 + likes*1`）を算出。投稿後 12 時間以上のスロット別中央値（5 件未満時は 200 views）を基準に `win` / `neutral` / `lose` / `pending` を付与。
- `analyze.js`: スロット別成熟投稿が `minSampleGate`（既定 10 件）に達した後にのみ、`views >= minWinViews`（既定 200）の勝ち投稿から勝ち切り口・カテゴリ・タグ・時間帯を集計し `playbook.json` / `winners.json` を更新。

## 4. データスキーマ（`data/`, `version: 2`）

- `own_posts.json`: `{ version: 2, posts: [...] }`（最大 500 件）
- `account_insights.json`: `{ version: 2, daily: [...] }`（最大 365 日）
- `playbook.json`: `{ version: 2, updatedAt, nicheId, stats: { bySlot, accountLatest }, learned: { winningAngles, winningPatterns, minSampleGate: 10, minWinViews: 200 } }`
- `winners.json`: `{ version: 2, winners: [...] }`
- `pending_replies.json`: `{ version: 2, items: [...] }`（24 時間超または 3 回失敗で自動破棄）
- `archive_bousai_own_posts.json`: v1 移行時の過去データアーカイブ（読み取り専用保全）
