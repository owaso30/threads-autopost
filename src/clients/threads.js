/**
 * @fileoverview Threads Graph API v1.0 クライアント。投稿公開・カルーセル制御・遅延リプライ・インサイト取得を担当する。
 *
 * 責務:
 * - コンテナ作成 → ステータス完了ポーリング（`waitForContainerFinished`） → `threads_publish` の2段階公開
 * - カルーセル投稿時の公開画像 URL 事前疎通確認（HEAD / Range GET）と安全フォールバック（>=2枚: CAROUSEL / 1枚: IMAGE / 0枚: TEXT）
 * - アフィリエイト自己リプライの遅延送信（`REPLY_DELAY_SEC`）
 * - メディア別 / アカウント日次インサイトの取得
 *
 * 注意点:
 * - `accessToken` は URL クエリやエラーメッセージへ漏洩させない（エラー文は `sanitizeErrorMessage` で整形）。
 * - メディアインサイトに旧 `clicks` 指標は存在しないため要求しない。アカウントインサイトではスコープ非対応時に `clicks` を外して自動リトライする。
 */

import { THREADS_API } from "../core/config.js";

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveCredentials(overrides = {}) {
  const accessToken = overrides.accessToken ?? process.env.THREADS_ACCESS_TOKEN ?? "";
  const userId = overrides.userId ?? process.env.THREADS_USER_ID ?? "";
  if (!accessToken || !userId) {
    throw new Error("THREADS_ACCESS_TOKEN と THREADS_USER_ID が必要です");
  }
  return { accessToken, userId };
}

function sanitizeErrorMessage(data, status) {
  const msg = data?.error?.message || data?.error_description || `HTTP ${status}`;
  return String(msg).slice(0, 240);
}

/**
 * Threads Graph API v1.0 へ GET リクエストを送信する。
 *
 * @param {string} path - エンドポイント相対パス
 * @param {Object} [params={}] - クエリパラメータ
 * @param {Object} [opts={}] - 認証オーバーライド・fetchFn DI
 * @returns {Promise<{ ok: boolean, status: number, data: Object }>}
 */
export async function threadsGet(path, params = {}, opts = {}) {
  const { fetchFn = fetch } = opts;
  const { accessToken } = resolveCredentials(opts);
  const url = new URL(`${THREADS_API}/${path.replace(/^\//, "")}`);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  url.searchParams.set("access_token", accessToken);

  const res = await fetchFn(url.toString(), { method: "GET" });
  const data = await res.json();
  return { ok: res.ok, status: res.status, data };
}

/**
 * Threads Graph API v1.0 へ POST リクエスト（`application/x-www-form-urlencoded`）を送信する。
 *
 * @param {string} path - エンドポイント相対パス
 * @param {Object} [params={}] - フォームパラメータ
 * @param {Object} [opts={}] - 認証オーバーライド・fetchFn DI
 * @returns {Promise<{ ok: boolean, status: number, data: Object }>}
 */
export async function threadsPost(path, params = {}, opts = {}) {
  const { fetchFn = fetch } = opts;
  const { accessToken } = resolveCredentials(opts);
  const body = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      body.set(key, String(value));
    }
  }
  body.set("access_token", accessToken);

  const res = await fetchFn(`${THREADS_API}/${path.replace(/^\//, "")}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const data = await res.json();
  return { ok: res.ok, status: res.status, data };
}

/**
 * 画像 URL が外部から HTTPS で到達可能であり、`image/*` の Content-Type を返すかを検証する。
 *
 * @param {string} url - 検証対象 URL
 * @param {Object} [opts={}] - fetchFn DI オプション
 * @returns {Promise<boolean>} 公開画像として利用可能なら `true`
 */
export async function verifyPublicImageUrl(url, opts = {}) {
  const { fetchFn = fetch } = opts;
  if (!url || !/^https:\/\//i.test(url)) return false;

  try {
    let res = await fetchFn(url, { method: "HEAD" });
    // HEAD を拒否する CDN/サーバー向けに 1 バイトの Range GET へフォールバック
    if (res.status === 405) {
      res = await fetchFn(url, {
        method: "GET",
        headers: { Range: "bytes=0-0" },
      });
    }
    if (!res.ok) return false;
    const contentType = res.headers?.get?.("content-type") || "";
    return contentType.toLowerCase().startsWith("image/");
  } catch {
    return false;
  }
}

/**
 * メディアコンテナの処理ステータスが `FINISHED` になるまでポーリング待機する。
 * `ERROR` / `EXPIRED` またはタイムアウト時は例外を送出する。
 *
 * @param {string} containerId - Threads コンテナ ID
 * @param {Object} [opts={}] - ポーリング設定・DI オプション
 * @returns {Promise<Object>} 完了時のステータスデータ
 */
export async function waitForContainerFinished(
  containerId,
  { maxWaitMs = 60000, pollIntervalMs = 3000, ...opts } = {}
) {
  const { sleepFn = defaultSleep } = opts;
  const start = Date.now();
  const maxAttempts = Math.max(1, Math.ceil(maxWaitMs / Math.max(1, pollIntervalMs)));

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const { ok, status, data } = await threadsGet(
      containerId,
      { fields: "status,error_message" },
      opts
    );
    if (!ok) {
      throw new Error(`コンテナ状態取得失敗 (${status}): ${sanitizeErrorMessage(data, status)}`);
    }

    const containerStatus = data?.status;
    if (containerStatus === "FINISHED") {
      return data;
    }
    if (containerStatus === "ERROR" || containerStatus === "EXPIRED") {
      throw new Error(
        `コンテナ処理失敗 (${containerStatus}): ${data?.error_message || "unknown error"}`
      );
    }

    if (Date.now() - start >= maxWaitMs) break;
    await sleepFn(pollIntervalMs);
  }

  throw new Error(`コンテナ処理タイムアウト (${containerId})`);
}

/**
 * 単一画像（`IMAGE`）またはテキストのみ（`TEXT`）の投稿を公開する。
 * 画像コンテナ作成に失敗した場合は自動的に `TEXT` 投稿へフォールバックする。
 *
 * @param {Object} [params={}] - 投稿内容と DI オプション
 * @returns {Promise<{ id: string, mediaTypeUsed: string, publishedImageCount: number }>}
 */
export async function publishSinglePost({
  text,
  topicTag,
  imageUrl = "",
  replyToId = "",
  ...opts
} = {}) {
  const { userId } = resolveCredentials(opts);
  const payload = { text };
  if (topicTag) payload.topic_tag = topicTag;
  if (replyToId) payload.reply_to_id = replyToId;

  if (imageUrl && !replyToId) {
    payload.media_type = "IMAGE";
    payload.image_url = imageUrl;
  } else {
    payload.media_type = "TEXT";
  }

  let created = await threadsPost(`${userId}/threads`, payload, opts);
  // 画像取得失敗等による投稿不能を避けるため、IMAGE 作成失敗時は TEXT のみで再試行する
  if ((!created.ok || !created.data?.id) && payload.media_type === "IMAGE") {
    delete payload.image_url;
    payload.media_type = "TEXT";
    created = await threadsPost(`${userId}/threads`, payload, opts);
  }

  if (!created.ok || !created.data?.id) {
    throw new Error(
      `コンテナ作成失敗 (${created.status}): ${sanitizeErrorMessage(created.data, created.status)}`
    );
  }

  await waitForContainerFinished(created.data.id, opts);

  const published = await threadsPost(
    `${userId}/threads_publish`,
    { creation_id: created.data.id },
    opts
  );
  if (!published.ok || !published.data?.id) {
    throw new Error(
      `公開失敗 (${published.status}): ${sanitizeErrorMessage(published.data, published.status)}`
    );
  }

  return {
    id: published.data.id,
    mediaTypeUsed: payload.media_type,
    publishedImageCount: payload.media_type === "IMAGE" ? 1 : 0,
  };
}

/**
 * 画像付き投稿を公開する（2枚以上有効なら `CAROUSEL`、1枚なら `IMAGE`、0枚なら `TEXT` へ自動フォールバック）。
 * v2 仕様では表紙 1 枚カード生成のため実質的に `IMAGE` フォールバック経路が主系となる。
 *
 * @param {Object} [params={}] - 投稿テキスト・トピックタグ・画像 URL 配列
 * @returns {Promise<{ id: string, mediaTypeUsed: string, publishedImageCount: number }>}
 */
export async function publishCarouselPost({
  text,
  topicTag,
  imageUrls = [],
  ...opts
} = {}) {
  const { userId } = resolveCredentials(opts);
  const validUrls = [];
  for (const url of imageUrls) {
    if (await verifyPublicImageUrl(url, opts)) {
      validUrls.push(url);
    }
  }

  const childIds = [];
  for (const url of validUrls) {
    const childRes = await threadsPost(
      `${userId}/threads`,
      {
        media_type: "IMAGE",
        image_url: url,
        is_carousel_item: "true",
      },
      opts
    );
    if (!childRes.ok || !childRes.data?.id) continue;

    try {
      await waitForContainerFinished(childRes.data.id, opts);
      childIds.push(childRes.data.id);
    } catch {
      // 処理失敗したカルーセル要素は除外し、残りの有効画像で続行する
    }
  }

  if (childIds.length >= 2) {
    const parentPayload = {
      media_type: "CAROUSEL",
      children: childIds.join(","),
      text,
    };
    if (topicTag) parentPayload.topic_tag = topicTag;

    const parentRes = await threadsPost(`${userId}/threads`, parentPayload, opts);
    if (!parentRes.ok || !parentRes.data?.id) {
      throw new Error(
        `カルーセル親コンテナ作成失敗 (${parentRes.status}): ${sanitizeErrorMessage(
          parentRes.data,
          parentRes.status
        )}`
      );
    }

    await waitForContainerFinished(parentRes.data.id, opts);

    const published = await threadsPost(
      `${userId}/threads_publish`,
      { creation_id: parentRes.data.id },
      opts
    );
    if (!published.ok || !published.data?.id) {
      throw new Error(
        `カルーセル公開失敗 (${published.status}): ${sanitizeErrorMessage(
          published.data,
          published.status
        )}`
      );
    }

    return {
      id: published.data.id,
      mediaTypeUsed: "CAROUSEL",
      publishedImageCount: childIds.length,
    };
  }

  // Threads API の CAROUSEL は子要素2件以上が必須のため、1枚のみ有効な場合は IMAGE 投稿へ切り替える
  if (childIds.length === 1 && validUrls[0]) {
    return publishSinglePost({ text, topicTag, imageUrl: validUrls[0], ...opts });
  }

  return publishSinglePost({ text, topicTag, imageUrl: "", ...opts });
}

/**
 * 既存投稿へのテキストリプライを指定秒数待機後に送信する。
 *
 * @param {Object} [params={}] - `text` / `replyToId` / `delaySec`
 * @returns {Promise<{ id: string, mediaTypeUsed: string, publishedImageCount: number }>}
 */
export async function publishReply({
  text,
  replyToId,
  delaySec = 0,
  ...opts
} = {}) {
  const { sleepFn = defaultSleep } = opts;
  // 親投稿公開直後のタイムライン反映・初速阻害を避けるため遅延を挟む
  if (delaySec > 0) {
    await sleepFn(delaySec * 1000);
  }
  return publishSinglePost({ text, replyToId, ...opts });
}

/**
 * 投稿単位のインサイト指標（`views, likes, replies, reposts, quotes, shares`）を取得する。
 *
 * @param {string} mediaId - Threads メディア ID
 * @param {Object} [opts={}] - DI オプション
 * @returns {Promise<{ views: number, likes: number, replies: number, reposts: number, quotes: number, shares: number }>}
 */
export async function fetchMediaInsights(mediaId, opts = {}) {
  const { ok, status, data } = await threadsGet(
    `${mediaId}/insights`,
    { metric: "views,likes,replies,reposts,quotes,shares" },
    opts
  );
  if (!ok) {
    throw new Error(`Insights取得失敗 (${status}): ${sanitizeErrorMessage(data, status)}`);
  }

  const metrics = { views: 0, likes: 0, replies: 0, reposts: 0, quotes: 0, shares: 0 };
  for (const row of data?.data || []) {
    const value = row.values?.[0]?.value ?? row.total_value?.value ?? 0;
    if (row.name in metrics) {
      metrics[row.name] = Number(value) || 0;
    }
  }
  return metrics;
}

/**
 * アカウント全体のインサイトを取得する。`clicks` が権限/仕様で拒否された場合は除外して再試行する。
 *
 * @param {Object} [params={}] - `since` / `until` Unix タイムスタンプおよび DI オプション
 * @returns {Promise<Object<string, number>>} 指標名ごとの数値マップ
 */
export async function fetchAccountInsights({ since, until, ...opts } = {}) {
  const { userId } = resolveCredentials(opts);
  const baseParams = {};
  if (since !== undefined) baseParams.since = since;
  if (until !== undefined) baseParams.until = until;

  let res = await threadsGet(
    `${userId}/threads_insights`,
    { ...baseParams, metric: "views,likes,replies,reposts,quotes,followers_count,clicks" },
    opts
  );

  if (!res.ok) {
    res = await threadsGet(
      `${userId}/threads_insights`,
      { ...baseParams, metric: "views,likes,replies,reposts,quotes,followers_count" },
      opts
    );
  }

  if (!res.ok) {
    throw new Error(
      `アカウントInsights取得失敗 (${res.status}): ${sanitizeErrorMessage(res.data, res.status)}`
    );
  }

  const metrics = {};
  for (const row of res.data?.data || []) {
    const value = row.values?.[0]?.value ?? row.total_value?.value ?? 0;
    metrics[row.name] = Number(value) || 0;
  }
  return metrics;
}
