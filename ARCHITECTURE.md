# ARCHITECTURE.md — Threads Auto Post Bot v2

## Overview
Phase 0–3 redesign replacing legacy news/bousai bots with a niche-configurable, guardrail-enforced Rakuten affiliate & value Threads bot.

## Phase Breakdown & Module Contracts

### Phase 0: Cleanup & Data Reset
- Removed `index.js`, `.github/workflows/autopost.yml`, `.github/workflows/bousai-pdca.yml`, and `bousai/`.
- Archived historical bousai posts to `data/archive_bousai_own_posts.json`.
- Initialized v2 schemas in `data/*.json`.

### Phase 1: Core Pipeline (`src/`)
- `src/config.js`: Loads env vars, constants, `config/niche.json` (`loadNicheConfig`), `config/sale_calendar.json` (`loadSaleCalendar`).
- `src/time.js`: JST helpers (`getJstParts`, `jstDateKey`, `formatJstDateLabel`, `weekdayJa`, `toJstHour`).
- `src/events.js`: `getActiveRakutenEvents(now, calendar)` resolves fixed monthly events (1st, 5/0 days, 18th) and major sale windows, returning `{ isEventDay, isMajorSale, eventSummary, recommendedAngles, monthSeasonKeywords }`.
- `src/store.js`: Async JSON persistence for `data/*.json` with retention limits (e.g. `own_posts` max 500).
- `src/schedule.js`:
  - `resolveSlot({ requestedSlot, now })`: `engagement` (06–10), `value` (11–16), `affiliate` (17–23).
  - `decidePostAction({ slot, ownPosts, eventInfo, now, force })`: Enforces max 3 posts/day, 1 per slot/day, >=2.5h interval, and 70:30 non-affiliate/affiliate ratio (switching non-event `affiliate` to `value` if 7-day affiliate ratio >= 35% or previous day had an affiliate post).
- `src/guardrails.js`:
  - `sanitizeHashtags(text)`: Strips hashtags except `#PR`.
  - `validatePostDraft({ slot, parentText, replyText, topicTag, item, now, recentPosts, nicheConfig })`: Enforces <=500 chars, allowed `topicTag`, banned/fabricated phrases, JST weekday consistency, 2-gram Jaccard similarity (<0.45) & prefix uniqueness, parent-no-URL + leading PR tag + concrete numbers for `affiliate`, and Rakuten affiliate URL in reply.
- `src/generate.js`: OpenAI (`gpt-5.4-mini`, JSON mode, injectable client) generation for `engagement`, `value` (with `slides`), and `affiliate` (4 rotating angles: `deal_math`, `failure_avoid`, `event_rush`, `qol_upgrade`, with `slides` and deterministic Rakuten URL + disclaimer footer), auto-retrying up to 2 times on guardrail failure.

### Phase 2 (Next Batch): Rakuten Scoring & Carousel Rendering
- `src/rakuten.js`: Rakuten Ichiba API v2026/v2022 search, normalization, and strict affiliate URL validation.
- `src/scoring.js`: Deterministic hard-cutoff filtering and 0-100 scoring (`priceBand`, `reviews`, `dealValue`, `commission`, `seasonEvent`).
- `src/cards.js`: SVG-to-PNG rendering via `@resvg/resvg-js` into `docs/cards/` (served over GitHub Pages / `CAROUSEL_IMAGE_BASE_URL`), never touching Meta review files in `docs/`.
- `src/threads.js`: `CAROUSEL` / `IMAGE` / `TEXT` container creation, status polling, delayed affiliate reply (`REPLY_DELAY_SEC`), media insights, and account insights.

### Phase 3: PDCA, Insights & Automation
- `src/insights.js` & `src/analyze.js`: Media + account insights collection with self-reply exclusion (`organicReplies`) and slot-separated verdicts (`win`/`neutral`/`lose`/`pending`); updates `playbook.json` and `winners.json` only when `sampleSize >= minSampleGate` (10) and `views >= minWinViews` (200).
- `src/post.js`: Unified 3-slot posting pipeline (`runPostPipeline`), pending reply recovery queue (`processPendingReplies`), and `docs/cards/` git publishing (`publishCardsToGit`).
- `src/cli.js` & `.github/workflows/threads-bot.yml`: Unified CLI entrypoint (`post`, `learn`, `insights`, `analyze`, `dry-run`) and scheduled GitHub Actions workflow.

## Data Schemas (`data/`, `version: 2`)
- `own_posts.json`: `{ version: 2, posts: [...] }`
- `account_insights.json`: `{ version: 2, daily: [...] }`
- `playbook.json`: `{ version: 2, updatedAt, nicheId, stats: { bySlot }, learned: { winningAngles, winningPatterns, minSampleGate: 10, minWinViews: 200 } }`
- `winners.json`: `{ version: 2, winners: [...] }`
- `pending_replies.json`: `{ version: 2, items: [...] }`
