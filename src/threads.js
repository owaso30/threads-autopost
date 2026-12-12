import { THREADS_API } from "./config.js";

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
 * Perform a GET request against Threads Graph API v1.0 without exposing tokens.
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
 * Perform a POST request against Threads Graph API v1.0 without exposing tokens.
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
 * Verify that an image URL is publicly reachable and returns an image/* content-type.
 */
export async function verifyPublicImageUrl(url, opts = {}) {
  const { fetchFn = fetch } = opts;
  if (!url || !/^https:\/\//i.test(url)) return false;

  try {
    let res = await fetchFn(url, { method: "HEAD" });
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
 * Poll container status until FINISHED, or throw on ERROR/EXPIRED/timeout.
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
 * Publish a single IMAGE or TEXT post (with automatic TEXT fallback if IMAGE fails).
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
 * Publish a CAROUSEL post with URL verification and safe 1-image/TEXT fallbacks.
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
      // Exclude failed carousel item and continue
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

  if (childIds.length === 1 && validUrls[0]) {
    return publishSinglePost({ text, topicTag, imageUrl: validUrls[0], ...opts });
  }

  return publishSinglePost({ text, topicTag, imageUrl: "", ...opts });
}

/**
 * Publish a TEXT reply to an existing post after optional delay.
 */
export async function publishReply({
  text,
  replyToId,
  delaySec = 0,
  ...opts
} = {}) {
  const { sleepFn = defaultSleep } = opts;
  if (delaySec > 0) {
    await sleepFn(delaySec * 1000);
  }
  return publishSinglePost({ text, replyToId, ...opts });
}

/**
 * Fetch media insights metrics (without legacy clicks: 0).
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
 * Fetch account-level insights, retrying without clicks if unsupported by scope.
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
