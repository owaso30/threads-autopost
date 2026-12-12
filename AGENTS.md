# AGENTS.md — Threads Auto Post Bot (v2)

## Project Goal
Niche-driven Threads affiliate & daily value bot focused on Rakuten Ichiba deals, household essentials, and time-saving goods (`rakuten-deals-daily`).
Operates on a strict **70% non-affiliate (engagement/value) : 30% affiliate** cadence with deterministic guardrails and data-driven PDCA.

## Directory Layout
- `config/` — Niche definition (`niche.json`) and Rakuten sale calendar (`sale_calendar.json`).
- `src/` — Clean ESM modules (`config.js`, `time.js`, `events.js`, `store.js`, `schedule.js`, `guardrails.js`, `generate.js`, `rakuten.js`, `scoring.js`, `cards.js`, `threads.js`, `insights.js`, `analyze.js`, `post.js`, `cli.js`).
- `data/` — Runtime JSON state (`own_posts.json`, `account_insights.json`, `playbook.json`, `winners.json`, `pending_replies.json`, `archive_bousai_own_posts.json`).
- `docs/` — **Meta App Review static pages** (`index.html`, `privacy.html`, `terms.html`, `deletion.html`, `style.css`, `app-icon.png`) served via GitHub Pages (`main:/docs`).
- `tests/` — `node:test` unit tests (`*.test.js`).

## Absolute Prohibitions
1. **NEVER modify or delete existing `docs/` Meta review files** (`app-icon.png`, `deletion.html`, `index.html`, `privacy.html`, `style.css`, `terms.html`). Generated carousel PNGs in Batch 2+ must go to a separate subdirectory (e.g., `docs/assets/carousel/`).
2. **NEVER reintroduce Amazon auto-search fallback or Rakuten-image borrowing** for non-Rakuten links. All affiliate links must be genuine Rakuten affiliate URLs (`hb.afl.rakuten.co.jp` or `a.r10.to`).
3. **NEVER fabricate first-person product ownership/usage** ("実際に使ってみたら", "昨日届いた", etc.). Posts must rely on objective data (price, point rate, unit price, review score/count) and practical buyer perspectives.
4. **NEVER spam hashtags** in post bodies. Only `#PR` / `【PR】` is allowed; `topic_tag` must be a single tag from `config/niche.json#allowedTopicTags`.
5. **NEVER output or commit secrets** (`.env`, API keys, access tokens).

## Key Commands
```sh
npm test              # Run all node:test unit tests
npm run bot:dry-run   # Dry-run post pipeline without publishing
npm run bot:post      # Execute scheduled post
npm run bot:learn     # Collect insights and update playbook
```

## Git Local Config Rule
Before committing in this repository, ensure local git author is set to:
```sh
git config --local user.name "owaso30"
git config --local user.email "109898108+owaso30@users.noreply.github.com"
```

## Coding Conventions
- Node.js >= 22 ESM (`"type": "module"`).
- Keep functions small, deterministic where possible, and dependency-injectable (e.g., OpenAI client in `generate.js`) for offline testing.
- All dates/times for scheduling and weekday checks use **JST (UTC+9)**.
