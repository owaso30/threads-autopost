# Threads Auto Post Bot (v2)

楽天市場のお得・高コスパ日用品＆実用ファッション速報（`rakuten-deals-daily` / ブランド名: **くらしお得ラボ**）向けの Threads 自動投稿＆PDCA ボットです。

## 投稿設計（70:30 比率）

| 時間帯 (JST) | スロット | 形式 | 役割・内容 |
| --- | --- | --- | --- |
| 07:30 | `engagement` | 文章のみ | 生活者目線の共感＋丁寧な「です・ます」調（問いかけ約25%・非問いかけ約75%、70〜150字） |
| 12:15 | `value` | 文章のみ | 楽天お得ノウハウ・レビュー/単価の判断軸（問いかけ約25%・非問いかけ約75%、90〜170字） |
| 20:15 | `affiliate` | 表紙1枚画像＋自己リプ | 楽天選定商品の訴求親投稿（末尾 `#PR`）＋ 1080×1350 文字完結PNG ＋ 遅延リプで楽天リンク |

- 非イベント日は直近7日間のアフィリエイト比率（上限 35%）および前日アフィリ実績を見て、自動で `affiliate` → `value` へ切り替えます。
- `engagement` / `value` には URL・PR 表記・画像を付けません。`affiliate` のカードは外部商品画像を使わない 1 枚完結のポップチラシ風 PNG です。

## 主な機能

- **設定駆動 (`config/`)**: `niche.json` でジャンル・検索クエリ・NG/虚偽体験フレーズ・許可 `topicTag` を管理し、`sale_calendar.json` で 1日・5と0の日・18日・大型セールを自動判定します。
- **決定論的スコアリング＆ガードレール (`src/content/`)**:
  - レビュー 50 件以上 & ★4.2 以上、価格帯、14 日商品重複排除、直近 2 投稿ショップ重複排除で候補を絞り込み、0〜100 点で透明に採点。
  - 根拠のない数値の捏造検知 (`findUnsupportedNumbers`)、JST 曜日整合性、直近投稿との 2-gram Jaccard 類似度チェック、丁寧口調チェックを通過するまで自動リトライします。
- **表紙1枚完結 PNG 生成 (`src/content/cards.js`)**: `@resvg/resvg-js` で 1080×1350 (4:5) PNG を生成し、`docs/cards/` へ保存（14 日超の古いカードは自動清掃）。
- **ノイズ防止付き PDCA (`src/pdca/`)**: 自己リプライを除外した `organicReplies` で反応を計測し、スロット別中央値とサンプルゲート（10件以上・200 views 以上）を通過したパターンのみを `data/playbook.json` / `data/winners.json` に記録します。
- **定刻 Cron トリガー (`cloudflare-worker/` + `.github/workflows/threads-bot.yml`)**: Cloudflare Workers Cron Triggers を主系、GitHub Actions `on.schedule` をフォールバックとして `slot=auto` で起動し、既投稿スロットの重複を防止します。

## ディレクトリ構成

```text
.
├── .github/workflows/threads-bot.yml  # GitHub Actions 実行ワークフロー
├── cloudflare-worker/                 # 定刻起動用 Cloudflare Workers Cron Trigger
├── config/                            # niche.json / sale_calendar.json
├── data/                              # 実行時 JSON 状態 (version: 2)
├── docs/                              # Meta 審査用静的ページ & docs/cards/ (PNG公開先)
├── src/
│   ├── cli.js                         # CLI エントリポイント
│   ├── core/                          # config.js / time.js / store.js
│   ├── clients/                       # rakuten.js / threads.js
│   ├── content/                       # events.js / scoring.js / guardrails.js / generate.js / cards.js
│   ├── pipeline/                      # schedule.js / post.js
│   └── pdca/                          # insights.js / analyze.js
└── tests/                             # node:test 単体テスト一式
```

## 必要な環境変数 / GitHub Secrets & Variables

### Secrets（必須）
- `THREADS_ACCESS_TOKEN`
- `THREADS_USER_ID`
- `OPENAI_API_KEY`
- `RAKUTEN_APPLICATION_ID`
- `RAKUTEN_AFFILIATE_ID`
- `RAKUTEN_ACCESS_KEY`

### Variables（任意）
- `RAKUTEN_REFERER`（既定: `https://growfolio-note.com/`）
- `CAROUSEL_IMAGE_BASE_URL`（未設定時は `PUBLISH_CARDS_TO_GIT=true` により `raw.githubusercontent.com` URL を使用）
- `PUBLISH_CARDS_TO_GIT`（`true` で `docs/cards/` を自動コミット＆プッシュ）
- `CARD_FONT_DIR`（任意の日本語フォントディレクトリ上書き）
- `REPLY_DELAY_SEC`（親投稿後の自己リプライ待機秒数、既定: `120`）
- `DRY_RUN`（`true` で公開・Git push を抑止）

ローカル設定テンプレートは `.env.example` を参照してください（実 `.env` は `.gitignore` 対象）。

## ローカル実行・テスト

```sh
npm test                                                  # 全単体テスト実行
npm run bot:dry-run                                       # 指定/自動スロットのドライラン（APIキー未設定時は自動モック）
node src/cli.js dry-run --slot all --mock --out /tmp/cards # 全3スロットをモックでE2E検証（ワークツリー外へPNG出力）
node src/cli.js post --slot value                         # 指定スロット実行
npm run bot:learn                                         # 未送信リプ回収＋インサイト収集＋Playbook分析
```

## 推奨 Threads プロフィール Bio 例

```text
楽天のお得・高コスパ日用品＆時短グッズを毎日リサーチ📦
5と0のつく日・スーパーDEAL・買い回り攻略を数字で整理💡
※掲載リンクは楽天アフィリエイト（PR）を含みます
```
