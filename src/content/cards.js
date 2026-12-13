/**
 * @fileoverview アフィリエイト投稿用の 4:5 縦長（1080×1350）文字完結カード SVG/PNG レンダラ。
 *
 * 責務:
 * - `@resvg/resvg-js` を用いた高品質日本語タイポグラフィ・ポップチラシ風「表紙 1 枚完結」PNG の生成
 * - 日本語禁則・数値分割回避付きのテキスト折り返し（`wrapJapaneseText`）と幅推定（`estimateTextWidth`）
 * - `docs/cards/` への PNG 出力、および 14 日超の古い `YYYYMMDD-*.png` の安全な自動削除
 * - GitHub raw URL / `CAROUSEL_IMAGE_BASE_URL` を用いた公開 HTTPS 画像 URL 組み立て
 *
 * 注意点:
 * - v2 本番仕様では `affiliate` スロットの表紙 1 枚カードのみを生成する（`engagement` / `value` は文章のみ）。
 * - 外部商品画像（楽天商品画像等）の埋め込みは著作権・規約リスクおよび視認性低下を避けるため行わない。
 * - `docs/` 直下の Meta 審査用 HTML/CSS/アイコンは絶対に削除・上書きしない（`pruneOldCards` も `YYYYMMDD-*.png` のみ対象）。
 */

import { existsSync, readdirSync } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { ROOT_DIR } from "../core/config.js";
import { getJstParts, jstDateKey } from "../core/time.js";

const LINUX_FONT_CANDIDATES = [
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Medium.ttc",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/truetype/noto/NotoSansJP-Bold.ttf",
  "/usr/share/fonts/truetype/noto/NotoSansJP-Regular.ttf",
  "/usr/share/fonts/opentype/noto/NotoSansCJKjp-Black.otf",
  "/usr/share/fonts/opentype/noto/NotoSansCJKjp-Bold.otf",
  "/usr/share/fonts/opentype/noto/NotoSansCJKjp-Regular.otf",
];

const WINDOWS_FONT_CANDIDATES = [
  "C:/Windows/Fonts/YuGothB.ttc",
  "C:/Windows/Fonts/YuGothM.ttc",
  "C:/Windows/Fonts/YuGothR.ttc",
  "C:/Windows/Fonts/meiryo.ttc",
  "C:/Windows/Fonts/msgothic.ttc",
];

const FONT_FAMILY =
  "'Noto Sans CJK JP', 'Noto Sans JP', 'Yu Gothic', 'YuGothic', 'Meiryo', sans-serif";

const W = 1080;
const H = 1350;
const M = 64;
const CW = W - M * 2;

const C = {
  ink: "#231815",
  sub: "#5E5249",
  red: "#E5231B",
  orange: "#FF6A00",
  yellow: "#FFD60A",
  white: "#FFFFFF",
};

const EMPHASIS_REGEX =
  /(★\s?[0-9][0-9.]*|[¥￥]?[0-9][0-9,.]*(?:%|％|円|倍|件|個|本|枚|袋|kg|g|ml|L|回|分|時間|店舗|pt|ポイント)?)/g;

function listFontDir(dir) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((entry) => /\.(ttf|otf|ttc)$/i.test(entry))
    .map((entry) => path.join(dir, entry));
}

/**
 * 利用可能な日本語フォントファイルを優先順位順に解決する。
 * 優先順: 1) `CARD_FONT_DIR`、2) `assets/fonts/`、3) Linux Noto CJK、4) Windows システムフォント。
 *
 * @returns {Array<string>} 存在するフォントファイルパスの重複なし配列
 */
export function resolveJapaneseFontFiles() {
  const found = [
    ...listFontDir(process.env.CARD_FONT_DIR),
    ...listFontDir(path.join(ROOT_DIR, "assets", "fonts")),
  ];

  for (const candidate of [...LINUX_FONT_CANDIDATES, ...WINDOWS_FONT_CANDIDATES]) {
    if (existsSync(candidate)) {
      found.push(candidate);
    }
  }

  if (found.length === 0) {
    throw new Error(
      "日本語フォントが見つかりません。assets/fonts/ またはシステムに Noto Sans CJK / Windows 日本語フォントを配置してください"
    );
  }

  return [...new Set(found)];
}

/**
 * SVG 埋め込み用に XML 特殊文字をエスケープする。
 *
 * @param {string} [str=""] - エスケープ対象文字列
 * @returns {string}
 */
export function escapeXml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function charWeight(ch) {
  return /[\u0020-\u007e]/.test(ch) ? 0.55 : 1.0;
}

function weightedLength(str = "") {
  let total = 0;
  for (const ch of String(str)) total += charWeight(ch);
  return total;
}

const NO_LINE_START = new Set([..."。、，．,.・：:；;！？!?）」』】〕ー～ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ…%％円"]);
const KEEP_TOGETHER = /[0-9A-Za-z,.]/;

/**
 * 全角・半角の重み付き列幅でテキストを折り返す。
 * 簡易禁則処理（行頭句読点・単位の抑制）および英数字トークンの途中分断防止を行う。
 *
 * @param {string} [str=""] - 折り返し対象テキスト
 * @param {number} [maxWeightedCols=18] - 1行あたりの最大重み付き文字数
 * @returns {Array<string>} 折り返し後の行配列
 */
export function wrapJapaneseText(str = "", maxWeightedCols = 18) {
  const paragraphs = String(str || "").split(/\r?\n/);
  const lines = [];

  for (const para of paragraphs) {
    const chars = [...para.trim()];
    if (chars.length === 0) continue;

    let current = "";
    let weight = 0;
    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i];
      const w = charWeight(ch);
      const prev = current.slice(-1);
      const overflow = weight + w > maxWeightedCols;
      const hangs = NO_LINE_START.has(ch) && weight + w <= maxWeightedCols + 1.5;
      const inNumber = KEEP_TOGETHER.test(ch) && KEEP_TOGETHER.test(prev) && weight + w <= maxWeightedCols + 3;
      if (overflow && current && !hangs && !inNumber) {
        let carry = "";
        const tail = /[0-9A-Za-z,.]+$/.exec(current);
        if (KEEP_TOGETHER.test(ch) && tail && tail[0].length < current.length) {
          carry = tail[0];
          current = current.slice(0, -carry.length);
        }
        lines.push(current);
        current = carry + ch;
        weight = weightedLength(current);
      } else {
        current += ch;
        weight += w;
      }
    }
    if (current) lines.push(current);
  }

  return lines.length > 0 ? lines : [""];
}

function clampLines(lines, max) {
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = `${[...kept[max - 1]].slice(0, -1).join("")}…`;
  return kept;
}

function glyphEm(ch) {
  if (/[0-9]/.test(ch)) return 0.57;
  if (/[,.:;'`!|]/.test(ch)) return 0.28;
  if (ch === " ") return 0.25;
  if (/[A-Z]/.test(ch)) return 0.66;
  if (/[\u0020-\u007e]/.test(ch)) return 0.56;
  return 1.0;
}

/**
 * SVG 上での概算描画幅（px）を文字種別の em 比率から計算する。
 * `@resvg/resvg-js` には DOM の `getComputedTextLength` が存在しないため、レイアウト収まり判定に使用する。
 *
 * @param {string} [str=""] - 計測対象文字列
 * @param {number} [fontSize=40] - フォントサイズ（px）
 * @param {number} [letterSpacingEm=0] - 文字間隔（em）
 * @returns {number} 概算幅（px）
 */
export function estimateTextWidth(str = "", fontSize = 40, letterSpacingEm = 0) {
  const chars = [...String(str)];
  const em = chars.reduce((sum, ch) => sum + glyphEm(ch), 0);
  return em * fontSize + Math.max(0, chars.length - 1) * letterSpacingEm * fontSize;
}

/**
 * テキストを通常ランと数値強調ラン（価格・倍率・レビュー評価/件数等）へ分割する。
 *
 * @param {string} [str=""] - 分割対象文字列
 * @returns {Array<{ text: string, emphasis: boolean }>}
 */
export function splitEmphasisRuns(str = "") {
  const text = String(str);
  const runs = [];
  let last = 0;
  for (const match of text.matchAll(EMPHASIS_REGEX)) {
    const idx = match.index ?? 0;
    if (idx > last) runs.push({ text: text.slice(last, idx), emphasis: false });
    runs.push({ text: match[0], emphasis: true });
    last = idx + match[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), emphasis: false });
  return runs.filter((r) => r.text);
}

function fitSize(lines, max, min, width = CW, spacing = -0.02) {
  const widest = Math.max(...lines.map((l) => estimateTextWidth(l, 1, spacing)), 0.01);
  return Math.max(min, Math.min(max, Math.floor(width / widest)));
}

function t({ x, y, size, weight = 700, fill = C.ink, anchor = "start", spacing = 0, opacity, transform, content }) {
  const ls = spacing ? ` letter-spacing="${(spacing * size).toFixed(1)}"` : "";
  const op = opacity !== undefined ? ` fill-opacity="${opacity}"` : "";
  const tf = transform ? ` transform="${transform}"` : "";
  return `<text x="${x}" y="${y}" font-family="${FONT_FAMILY}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${ls}${op}${tf}>${content}</text>`;
}

function colorRuns(line, { base, emph, marker = "" }) {
  const segments = [];
  const idx = marker ? line.indexOf(marker) : -1;
  if (idx >= 0) {
    if (idx > 0) segments.push({ text: line.slice(0, idx), mark: false });
    segments.push({ text: marker, mark: true });
    if (idx + marker.length < line.length) segments.push({ text: line.slice(idx + marker.length), mark: false });
  } else {
    segments.push({ text: line, mark: Boolean(marker) && marker.includes(line) });
  }
  return segments
    .flatMap((seg) =>
      seg.mark ? [{ text: seg.text, emphasis: true }] : splitEmphasisRuns(seg.text)
    )
    .map((r) => `<tspan fill="${r.emphasis ? emph : base}">${escapeXml(r.text)}</tspan>`)
    .join("");
}

function defs() {
  return `<defs>
    <filter id="fiber" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.004 0.03" numOctaves="1" seed="3" result="noise"/>
      <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0.55  0 0 0 0 0.42  0 0 0 0 0.3  0.14 0 0 0 -0.04"/>
    </filter>
    <linearGradient id="warmScene" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FF5E1A"/>
      <stop offset="0.45" stop-color="#E5231B"/>
      <stop offset="1" stop-color="#8F1111"/>
    </linearGradient>
    <radialGradient id="popGlow" cx="0.5" cy="0.32" r="0.68">
      <stop offset="0" stop-color="#FFE066" stop-opacity="0.36"/>
      <stop offset="0.55" stop-color="#FF7B00" stop-opacity="0.14"/>
      <stop offset="1" stop-color="#5A0E0E" stop-opacity="0"/>
    </radialGradient>
    <pattern id="stripes" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
      <rect width="9" height="22" fill="#FFFFFF" fill-opacity="0.07"/>
    </pattern>
    <pattern id="popDots" width="28" height="28" patternUnits="userSpaceOnUse">
      <circle cx="8" cy="8" r="2.2" fill="#FFD60A" fill-opacity="0.12"/>
      <circle cx="22" cy="22" r="1.6" fill="#FFFFFF" fill-opacity="0.08"/>
    </pattern>
  </defs>`;
}

function popCoverBackground() {
  const cx = 540;
  const cy = 400;
  const rays = [];
  const count = 16;
  const radius = 1400;
  for (let i = 0; i < count; i += 2) {
    const a1 = (Math.PI * 2 * i) / count;
    const a2 = (Math.PI * 2 * (i + 1)) / count;
    const x1 = (cx + radius * Math.cos(a1)).toFixed(1);
    const y1 = (cy + radius * Math.sin(a1)).toFixed(1);
    const x2 = (cx + radius * Math.cos(a2)).toFixed(1);
    const y2 = (cy + radius * Math.sin(a2)).toFixed(1);
    rays.push(`<path d="M${cx} ${cy} L${x1} ${y1} L${x2} ${y2} Z" fill="#FFE066" fill-opacity="0.09"/>`);
  }
  return `<rect width="${W}" height="${H}" fill="url(#warmScene)"/>
  ${rays.join("\n  ")}
  <rect width="${W}" height="${H}" fill="url(#popGlow)"/>
  <rect width="${W}" height="${H}" fill="url(#stripes)" opacity="0.65"/>
  <rect width="${W}" height="${H}" fill="url(#popDots)"/>
  <rect width="${W}" height="${H}" filter="url(#fiber)" opacity="0.55"/>
  <rect width="${W}" height="${H}" fill="#140806" fill-opacity="0.18"/>`;
}

function starburst(cx, cy, { top, main, r = 150, rotate = -10, fill = C.red }) {
  const spikes = 20;
  const pts = [];
  for (let i = 0; i < spikes * 2; i += 1) {
    const rad = i % 2 === 0 ? r : r * 0.8;
    const a = (Math.PI * i) / spikes;
    pts.push(`${(cx + rad * Math.cos(a)).toFixed(1)},${(cy + rad * Math.sin(a)).toFixed(1)}`);
  }
  const mainSize = Math.min(92, Math.floor((r * 1.35) / Math.max(estimateTextWidth(main, 1), 0.01)));
  return `<g transform="rotate(${rotate} ${cx} ${cy})">
    <polygon points="${pts.join(" ")}" fill="${fill}" stroke="${C.white}" stroke-width="6" stroke-linejoin="round"/>
    ${top ? t({ x: cx, y: cy - mainSize * 0.42, size: 30, weight: 900, fill: C.yellow, anchor: "middle", content: escapeXml(top) }) : ""}
    ${t({ x: cx, y: cy + mainSize * (top ? 0.62 : 0.35), size: mainSize, weight: 900, fill: C.white, anchor: "middle", spacing: -0.02, content: escapeXml(main) })}
  </g>`;
}

function buildOutlinedText({ x, y, size, weight = 900, fill = C.white, stroke = "#231815", strokeWidth = 10, spacing = -0.02, anchor = "start", content }) {
  const ls = spacing ? ` letter-spacing="${(spacing * size).toFixed(1)}"` : "";
  return `<text x="${x}" y="${y}" font-family="${FONT_FAMILY}" font-size="${size}" font-weight="${weight}" fill="${stroke}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round" text-anchor="${anchor}"${ls}>${content}</text>
  <text x="${x}" y="${y}" font-family="${FONT_FAMILY}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${ls}>${content}</text>`;
}

function buildAffiliateCover(s, ctx) {
  const parts = [popCoverBackground()];

  // 右上の視認性の高い PR バッジ
  const prX = W - M - 82;
  const prY = 48;
  parts.push(
    `<rect x="${prX + 3}" y="${prY + 3}" width="82" height="44" rx="10" fill="#140806" fill-opacity="0.7"/>`,
    `<rect x="${prX}" y="${prY}" width="82" height="44" rx="10" fill="#140806" fill-opacity="0.82" stroke="${C.yellow}" stroke-width="2.5"/>`,
    t({ x: prX + 41, y: prY + 31, size: 25, weight: 900, fill: C.white, anchor: "middle", content: "PR" })
  );

  let y = 48;
  if (s.kicker) {
    const kSize = 32;
    const maxKickerW = W - M * 2 - 110;
    const kText = clampLines(wrapJapaneseText(s.kicker, 16), 1)[0];
    const kW = Math.min(maxKickerW, Math.round(estimateTextWidth(kText, kSize) + 48));
    const kActualSize = Math.min(kSize, Math.floor((kW - 40) / Math.max(estimateTextWidth(kText, 1), 0.01)));
    parts.push(
      `<rect x="${M + 5}" y="${y + 5}" width="${kW}" height="58" rx="10" fill="#231815"/>`,
      `<rect x="${M}" y="${y}" width="${kW}" height="58" rx="10" fill="${C.yellow}" stroke="#231815" stroke-width="4"/>`,
      t({ x: M + 22, y: y + 40, size: kActualSize, weight: 900, fill: C.ink, content: escapeXml(kText) })
    );
    y += 78;
  } else {
    y += 66;
  }

  if (s.name) {
    const nameLines = clampLines(wrapJapaneseText(s.name, 17), 2).filter(Boolean);
    const nameSize = fitSize(nameLines, 52, 36, CW);
    nameLines.forEach((line, i) => {
      parts.push(
        buildOutlinedText({
          x: M,
          y: y + nameSize + i * (nameSize + 10),
          size: nameSize,
          fill: C.white,
          stroke: "#231815",
          strokeWidth: 9,
          content: escapeXml(line),
        })
      );
    });
    y += nameLines.length * (nameSize + 10) + 14;
  }

  const priceLines = clampLines(String(s.hook || "").split(/\n/).filter(Boolean), 2);
  // ポイント爆弾バッジ（burst）がある場合は右側のスペースを空けて重なりを防ぐ
  const priceWidthLimit = s.burst?.main ? CW - 270 : CW;
  const priceSize = priceLines.length > 0 ? fitSize(priceLines, s.burst?.main ? 108 : 126, 62, priceWidthLimit) : 64;
  priceLines.forEach((line, i) => {
    const py = y + priceSize + i * priceSize * 1.1;
    parts.push(
      `<text x="${M}" y="${py}" font-family="${FONT_FAMILY}" font-size="${priceSize}" font-weight="900" fill="#231815" stroke="#231815" stroke-width="14" stroke-linejoin="round" letter-spacing="${(-0.02 * priceSize).toFixed(1)}">${escapeXml(line)}</text>`,
      t({
        x: M,
        y: py,
        size: priceSize,
        weight: 900,
        fill: C.white,
        spacing: -0.02,
        content: colorRuns(line, { base: C.white, emph: C.yellow, marker: s.marker }),
      })
    );
  });
  const priceBottom = y + (priceLines.length > 0 ? priceSize + Math.max(0, priceLines.length - 1) * priceSize * 1.1 : 0);

  let heroBottom = priceBottom;
  if (s.dealBadge) {
    const bY = priceBottom + 16;
    const bText = clampLines(wrapJapaneseText(s.dealBadge, 18), 1)[0];
    const bSize = 28;
    const maxBW = s.burst?.main ? CW - 265 : CW;
    const bW = Math.min(maxBW, Math.round(estimateTextWidth(bText, bSize) + 46));
    const bActualSize = Math.min(bSize, Math.floor((bW - 38) / Math.max(estimateTextWidth(bText, 1), 0.01)));
    parts.push(
      `<rect x="${M + 4}" y="${bY + 4}" width="${bW}" height="50" rx="25" fill="#140806" fill-opacity="0.7"/>`,
      `<rect x="${M}" y="${bY}" width="${bW}" height="50" rx="25" fill="#1F1412" stroke="${C.yellow}" stroke-width="3"/>`,
      t({ x: M + 22, y: bY + 35, size: bActualSize, weight: 900, fill: C.yellow, content: escapeXml(bText) })
    );
    heroBottom = bY + 54;
  }

  if (s.burst?.main) {
    const r = 116;
    const burstCy = Math.max(y + 72, Math.min(heroBottom - 36, y + priceSize * 0.72));
    parts.push(starburst(W - M - 110, burstCy, { top: s.burst.top, main: s.burst.main, r, fill: "#D91E18" }));
    heroBottom = Math.max(heroBottom, burstCy + r * 0.88);
  }

  let cursorY = heroBottom + 22;

  // 基本情報チラシバッジ（表示価格・送料・レビュー・評価・単価）
  const facts = (s.facts || []).slice(0, 5);
  if (facts.length > 0) {
    const cols = facts.length <= 4 ? facts.length : 3;
    const rowsCount = Math.ceil(facts.length / cols);
    const gap = 12;
    const bw = (CW - gap * (cols - 1)) / cols;
    const bh = rowsCount === 1 ? 116 : 96;
    facts.forEach((fact, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = M + col * (bw + gap);
      const fy = cursorY + row * (bh + gap);
      const isHighlight = fact.label === "1個あたり" || fact.label === "1本あたり" || fact.label === "評価";
      const valSize = Math.min(rowsCount === 1 ? 40 : 34, Math.floor((bw - 24) / Math.max(estimateTextWidth(fact.value, 1), 0.01)));
      parts.push(
        `<rect x="${x.toFixed(0)}" y="${fy}" width="${bw.toFixed(0)}" height="${bh}" rx="14" fill="${C.white}" stroke="#231815" stroke-width="3"/>`,
        `<rect x="${x.toFixed(0)}" y="${fy}" width="${bw.toFixed(0)}" height="10" rx="4" fill="${isHighlight ? C.orange : C.red}"/>`,
        t({ x: x + bw / 2, y: fy + (rowsCount === 1 ? 42 : 36), size: 22, weight: 700, fill: C.sub, anchor: "middle", content: escapeXml(fact.label) }),
        t({ x: x + bw / 2, y: fy + (rowsCount === 1 ? 92 : 78), size: valSize, weight: 900, fill: isHighlight ? C.red : C.ink, anchor: "middle", spacing: -0.02, content: escapeXml(fact.value) })
      );
    });
    cursorY += rowsCount * bh + (rowsCount - 1) * gap + 20;
  }

  // 下部エリア: メリット枠 & おすすめ対象枠（フッター帯 y=1282 の上までを動的に配分）
  const footerTop = 1282;
  const availableH = footerTop - 18 - cursorY;
  const merits = (s.merits || []).slice(0, 2);
  const fitChecks = (s.fitChecks || []).slice(0, 3);

  if (merits.length > 0 && fitChecks.length > 0) {
    const gapBetween = 18;
    const meritsH = Math.min(256, Math.max(190, Math.round(availableH * 0.46)));
    const fitsH = Math.max(210, availableH - meritsH - gapBetween);

    const mY = cursorY;
    parts.push(
      `<rect x="${M + 5}" y="${mY + 5}" width="${CW}" height="${meritsH}" rx="20" fill="#231815"/>`,
      `<rect x="${M}" y="${mY}" width="${CW}" height="${meritsH}" rx="20" fill="#FFFDF7" stroke="#231815" stroke-width="4"/>`,
      `<rect x="${M}" y="${mY}" width="${CW}" height="56" rx="16" fill="${C.red}" stroke="#231815" stroke-width="4"/>`,
      t({ x: M + 28, y: mY + 39, size: 28, weight: 900, fill: C.yellow, content: "★ ここがお得＆注目メリット" })
    );
    const mAreaTop = mY + 72;
    const mStep = (meritsH - 82) / merits.length;
    merits.forEach((merit, i) => {
      const mLines = clampLines(wrapJapaneseText(merit, 23), 2);
      const mSize = mLines.length > 1 ? 28 : 32;
      const rowY = mAreaTop + i * mStep + (mStep - mLines.length * (mSize + 6)) / 2 + mSize * 0.85;
      const badgeCx = M + 46;
      const badgeCy = rowY - 10;
      parts.push(
        `<circle cx="${badgeCx}" cy="${badgeCy}" r="18" fill="${C.yellow}" stroke="#231815" stroke-width="3"/>`,
        `<polyline points="${badgeCx - 8},${badgeCy} ${badgeCx - 2},${badgeCy + 7} ${badgeCx + 9},${badgeCy - 7}" fill="none" stroke="#231815" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`,
        ...mLines.map((line, li) =>
          t({ x: M + 80, y: rowY + li * (mSize + 6), size: mSize, weight: 900, fill: C.ink, content: escapeXml(line) })
        )
      );
    });

    const fY = mY + meritsH + gapBetween;
    parts.push(
      `<rect x="${M + 5}" y="${fY + 5}" width="${CW}" height="${fitsH}" rx="20" fill="#140806" fill-opacity="0.65"/>`,
      `<rect x="${M}" y="${fY}" width="${CW}" height="${fitsH}" rx="20" fill="#231815" stroke="${C.yellow}" stroke-width="4"/>`,
      `<rect x="${M + 24}" y="${fY + 18}" width="310" height="44" rx="22" fill="${C.yellow}"/>`,
      t({ x: M + 179, y: fY + 49, size: 26, weight: 900, fill: C.ink, anchor: "middle", content: "こんな方におすすめ！" })
    );
    const fAreaTop = fY + 78;
    const fStep = (fitsH - 90) / fitChecks.length;
    fitChecks.forEach((fc, i) => {
      const fLines = clampLines(wrapJapaneseText(fc, 24), 2);
      const fSize = fLines.length > 1 ? 26 : 30;
      const rowY = fAreaTop + i * fStep + (fStep - fLines.length * (fSize + 6)) / 2 + fSize * 0.85;
      const bx = M + 28;
      const by = rowY - 24;
      parts.push(
        `<rect x="${bx}" y="${by}" width="28" height="28" rx="6" fill="${C.orange}" stroke="${C.white}" stroke-width="2"/>`,
        `<polyline points="${bx + 6},${by + 14} ${bx + 12},${by + 20} ${bx + 22},${by + 8}" fill="none" stroke="${C.white}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>`,
        ...fLines.map((line, li) =>
          t({ x: M + 72, y: rowY + li * (fSize + 6), size: fSize, weight: 700, fill: C.white, content: escapeXml(line) })
        )
      );
    });
  } else if (merits.length > 0 || fitChecks.length > 0) {
    // 片方のみ渡された場合の単一ボックスフォールバック
    const items = merits.length > 0 ? merits : fitChecks;
    const title = merits.length > 0 ? "★ ここがお得＆注目メリット" : "こんな方におすすめ！";
    const boxH = Math.min(340, Math.max(200, availableH));
    parts.push(
      `<rect x="${M}" y="${cursorY}" width="${CW}" height="${boxH}" rx="20" fill="#FFFDF7" stroke="#231815" stroke-width="4"/>`,
      `<rect x="${M}" y="${cursorY}" width="${CW}" height="56" rx="16" fill="${C.red}" stroke="#231815" stroke-width="4"/>`,
      t({ x: M + 28, y: cursorY + 39, size: 28, weight: 900, fill: C.yellow, content: title })
    );
    const step = (boxH - 80) / items.length;
    items.forEach((item, i) => {
      const iLines = clampLines(wrapJapaneseText(item, 24), 2);
      const iSize = 30;
      const rowY = cursorY + 72 + i * step + (step - iLines.length * (iSize + 6)) / 2 + iSize * 0.85;
      parts.push(
        ...iLines.map((line, li) =>
          t({ x: M + 36, y: rowY + li * (iSize + 6), size: iSize, weight: 900, fill: C.ink, content: escapeXml(line) })
        )
      );
    });
  }

  // 最下部のブランドフッター帯
  parts.push(
    `<rect x="0" y="${footerTop}" width="${W}" height="${H - footerTop}" fill="#140806" fill-opacity="0.78"/>`,
    t({ x: W / 2, y: footerTop + 44, size: 26, weight: 900, fill: C.yellow, anchor: "middle", content: escapeXml(ctx.footerLabel || "くらしお得ラボ") })
  );

  return parts;
}

/**
 * アフィリエイト表紙カード用の 1080×1350（4:5）SVG 文字列を生成する。
 *
 * @param {Object} [params={}] - スライドデータ・スロット名・ブランド表示名
 * @returns {string} 完成した SVG XML 文字列
 */
export function buildCardSvg({
  slide = {},
  slot = "affiliate",
  brandName = "",
  themeName = "くらしお得ラボ",
} = {}) {
  if (slot && slot !== "affiliate") {
    throw new Error(`非アフィリエイトスロット (${slot}) のカード生成は廃止されました`);
  }
  const footerLabel = String(brandName || themeName || "").slice(0, 28);
  const parts = buildAffiliateCover(slide || {}, { footerLabel });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  ${defs()}
  ${parts.filter(Boolean).join("\n  ")}
</svg>`;
}

/**
 * スライド配列を `@resvg/resvg-js` で 1080×1350 PNG ファイル群へレンダリングする。
 *
 * @param {Object} [params={}] - `{ slides, slot, brandName, themeName, outputDir, prefix, now }`
 * @returns {Promise<{ files: Array<Object>, fontFiles: Array<string> }>}
 */
export async function renderCarouselCards({
  slides = [],
  slot = "affiliate",
  brandName = "",
  themeName = "くらしお得ラボ",
  outputDir = "docs/cards",
  prefix = "",
  now = new Date(),
} = {}) {
  if (!Array.isArray(slides) || slides.length === 0) {
    return { files: [], fontFiles: [] };
  }

  const fontFiles = resolveJapaneseFontFiles();
  const absDir = path.isAbsolute(outputDir) ? outputDir : path.join(ROOT_DIR, outputDir);
  await mkdir(absDir, { recursive: true });

  const dateCompact = jstDateKey(now).replace(/-/g, "");
  const { hour, minute } = getJstParts(now);
  const timeStamp = `${String(hour).padStart(2, "0")}${String(minute).padStart(2, "0")}`;
  const slug = prefix ? `${prefix}-` : "";

  const files = [];
  for (let i = 0; i < slides.length; i += 1) {
    const svg = buildCardSvg({
      slide: slides[i],
      slot,
      brandName,
      themeName,
    });

    const resvg = new Resvg(svg, {
      font: {
        fontFiles,
        loadSystemFonts: true,
        defaultFontFamily: "Noto Sans CJK JP",
      },
      fitTo: { mode: "width", value: W },
    });
    const rendered = resvg.render();
    const pngBuffer = rendered.asPng();

    const fileName = `${dateCompact}-${timeStamp}-${slug}${slot}-${i + 1}.png`;
    const filePath = path.join(absDir, fileName);
    await writeFile(filePath, pngBuffer);

    const relativePath = path.posix.join(
      outputDir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""),
      fileName
    );

    files.push({
      path: filePath,
      relativePath,
      fileName,
      width: rendered.width,
      height: rendered.height,
      bytes: pngBuffer.length,
    });
  }

  return { files, fontFiles };
}

/**
 * `outputDir` 直下にある `YYYYMMDD-*.png` のうち、`maxAgeDays` より古いファイルを削除する。
 * Meta 審査用ページ等の非日付 PNG や他ファイルには一切触れない。
 *
 * @param {Object} [params={}] - `{ outputDir, maxAgeDays, now }`
 * @returns {Promise<{ deleted: Array<string> }>}
 */
export async function pruneOldCards({
  outputDir = "docs/cards",
  maxAgeDays = 14,
  now = new Date(),
} = {}) {
  const absDir = path.isAbsolute(outputDir) ? outputDir : path.join(ROOT_DIR, outputDir);
  if (!existsSync(absDir)) return { deleted: [] };

  const cutoffMs = now.getTime() - maxAgeDays * 24 * 3600000;
  const deleted = [];

  for (const entry of readdirSync(absDir)) {
    const match = /^(\d{4})(\d{2})(\d{2})-.*\.png$/i.exec(entry);
    if (!match) continue;

    const fileDateMs = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (fileDateMs < cutoffMs) {
      const target = path.join(absDir, entry);
      await unlink(target);
      deleted.push(entry);
    }
  }

  return { deleted };
}

/**
 * レンダリング済みカード PNG の公開 HTTPS URL 配列を組み立てる。
 * `CAROUSEL_IMAGE_BASE_URL` 未設定時は、GitHub raw URL（コミット SHA 固定）を使用する。
 *
 * @param {Object} [params={}] - `{ relativePaths, commitSha, repoSlug, baseUrlOverride }`
 * @returns {Array<string>} 公開 HTTPS URL 配列
 */
export function buildPublicCardUrls({
  relativePaths = [],
  commitSha = "main",
  repoSlug = "owaso30/threads-autopost",
  baseUrlOverride = "",
} = {}) {
  const override = String(baseUrlOverride || "").trim().replace(/\/+$/, "");
  return (relativePaths || []).map((rel) => {
    const cleanRel = String(rel || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (override) {
      return `${override}/${path.posix.basename(cleanRel)}`;
    }
    return `https://raw.githubusercontent.com/${repoSlug}/${commitSha}/${cleanRel}`;
  });
}
