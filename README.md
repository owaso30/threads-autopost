# Threads Auto Post Bot (v2)

楽天お得・高コスパ日用品＆時短グッズ速報（`rakuten-deals-daily`）向けの Threads 自動投稿＆PDCA ボットです。  
**非アフィリエイト 70%（朝の問いかけ `engagement` / 昼のお得ノウハウ `value`、どちらも文章のみ）：アフィリエイト 30%（夜の楽天商品紹介 `affiliate`）** の厳密な運用と決定論的ガードレールを備えています。

## 主な特徴
- **ジャンル設定駆動 (`config/niche.json`)**: カテゴリ・検索クエリ・禁止フレーズ・虚偽体験禁止フレーズ・許可 `topic_tag` を一元管理。
- **楽天セールカレンダー連動 (`config/sale_calendar.json`)**: 5と0のつく日、ワンダフルデー、ご愛顧感謝デー、スーパーSALE / お買い物マラソンを自動判定。
- **決定論的スコアリング＆ガードレール (`src/scoring.js`, `src/guardrails.js`)**: レビュー件数/評価・価格帯・ポイント倍率・14日重複排除・類似度チェック・JST曜日整合・正規楽天アフィリエイトURL検証を強制。
- **アフィリ投稿の 4:5 縦長カルーセル (`src/cards.js`)**: `@resvg/resvg-js` で 1080×1350 PNG を生成し、`docs/cards/` に保存・14日自動清掃。
- **ノイズ学習防止PDCA (`src/insights.js`, `src/analyze.js`)**: 自己リプ除外 (`organicReplies`)、スロット別中央値基準の勝敗判定、サンプルゲート（10件以上）通過時のみ `playbook.json` / `winners.json` を更新。

## 必要な GitHub Secrets / Variables
### Secrets
- `THREADS_ACCESS_TOKEN`
- `THREADS_USER_ID`
- `OPENAI_API_KEY`
- `RAKUTEN_APPLICATION_ID`
- `RAKUTEN_AFFILIATE_ID`
- `RAKUTEN_ACCESS_KEY`

### Variables（任意）
- `RAKUTEN_REFERER`（既定: `https://growfolio-note.com/`）
- `CAROUSEL_IMAGE_BASE_URL`（未設定時は `PUBLISH_CARDS_TO_GIT=true` により `raw.githubusercontent.com` URL を使用）

> 廃止済みの `AMAZON_ASSOCIATE_TAG` / `AMAZON_PAAPI_ACCESS_KEY` / `AMAZON_PAAPI_SECRET_KEY` は不要です。

## ローカル実行・テスト
```sh
npm test                                  # 全単体テスト実行
npm run bot:dry-run                       # 全/指定スロットのドライラン（APIキー未設定時は自動モック）
node src/cli.js dry-run --slot all --mock # 全3スロット E2E 検証（実PNGレンダリング含む）
node src/cli.js post --slot value         # 指定スロット実行
node src/cli.js learn                     # インサイト収集＋プレイブック更新
```

## 推奨 Threads プロフィール Bio 例
```text
楽天のお得・高コスパ日用品＆時短グッズを毎日リサーチ📦
5と0のつく日・スーパーDEAL・買い回り攻略を数字で整理💡
※掲載リンクは楽天アフィリエイト（PR）を含みます
```
