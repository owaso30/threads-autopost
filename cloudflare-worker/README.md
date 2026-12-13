# Cloudflare Workers Cron Trigger

GitHub Actions の `on.schedule` は混雑時に数十分〜数時間の遅延やスキップが発生するため、定刻精度の高い Cloudflare Workers Cron Triggers を主系トリガーとして `workflow_dispatch` を起動します。

GitHub Actions 側の `on.schedule` はフォールバックとして残していますが、`slot=auto`（JST 現在時刻から `resolveSlot()` で判定）かつ `decidePostAction()` による既投稿スロットのスキップにより二重投稿は発生しません。

## スケジュール（UTC / JST）

| Cron (UTC) | JST | `workflow_dispatch` inputs |
| --- | --- | --- |
| `0 22 * * *` | 07:00 | `{ "command": "learn" }` |
| `30 22 * * *` | 07:30 | `{ "command": "post", "slot": "auto" }` |
| `15 3 * * *` | 12:15 | `{ "command": "post", "slot": "auto" }` |
| `15 11 * * *` | 20:15 | `{ "command": "post", "slot": "auto" }` |

## 1. GitHub Fine-grained PAT の作成

1. GitHub Settings → Developer settings → Personal access tokens → Fine-grained tokens で新規作成。
2. **Repository access**: `Only select repositories` → `owaso30/threads-autopost` を選択。
3. **Repository permissions**:
   - `Actions`: **Read and write**（`workflow_dispatch` 実行に必須。他の権限は不要）

## 2. Cloudflare Workers へのデプロイ

```sh
cd cloudflare-worker
npx wrangler login
npx wrangler secret put GITHUB_TOKEN   # 上記 Fine-grained PAT を入力
npx wrangler deploy
```

設定値を変更したい場合は `wrangler.toml` の `[vars]`（`GITHUB_OWNER`, `GITHUB_REPO`, `GITHUB_WORKFLOW_ID`, `GITHUB_REF`）を編集してください。
