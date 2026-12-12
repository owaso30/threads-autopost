import { existsSync, readdirSync } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { ROOT_DIR } from "./config.js";
import { getJstParts, jstDateKey } from "./time.js";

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
  paper: "#FFF7EC",
  ink: "#231815",
  sub: "#5E5249",
  muted: "#9A8B7E",
  red: "#E5231B",
  deepRed: "#B3121A",
  orange: "#FF6A00",
  yellow: "#FFD60A",
  cream: "#FFF1DF",
  line: "#EADBC8",
  white: "#FFFFFF",
  star: "#FFB400",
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
 * Resolve available Japanese font files in priority order:
 * 1) CARD_FONT_DIR, 2) assets/fonts/, 3) Linux Noto CJK, 4) Windows system fonts.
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
 * Escape XML special characters for safe SVG interpolation.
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
 * Wrap Japanese/mixed text into lines bounded by weighted column width,
 * with simple kinsoku (no line-leading punctuation) and unbroken numbers.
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

function wrapSentences(str = "", maxWeightedCols = 20) {
  return String(str || "")
    .split(/\r?\n/)
    .flatMap((para) => para.split(/(?<=。)/))
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((s) => wrapJapaneseText(s, maxWeightedCols));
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
 * Approximate rendered width (px) of a text run for layout and marker placement.
 */
export function estimateTextWidth(str = "", fontSize = 40, letterSpacingEm = 0) {
  const chars = [...String(str)];
  const em = chars.reduce((sum, ch) => sum + glyphEm(ch), 0);
  return em * fontSize + Math.max(0, chars.length - 1) * letterSpacingEm * fontSize;
}

/**
 * Split text into plain / numeric-emphasis runs (prices, rates, counts).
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

/**
 * Color a line: marker substring and numeric runs get the emphasis color.
 */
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

/* ---------- backgrounds (procedural, no external assets) ---------- */

const SPECKS = (() => {
  let seed = 20261213;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  return Array.from({ length: 34 }, () => {
    const x = (rand() * 180).toFixed(1);
    const y = (rand() * 180).toFixed(1);
    const r = (0.6 + rand() * 1.3).toFixed(1);
    const o = (0.08 + rand() * 0.14).toFixed(2);
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="#7A5A3A" fill-opacity="${o}"/>`;
  }).join("");
})();

function defs() {
  return `<defs>
    <filter id="fiber" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.004 0.03" numOctaves="1" seed="3" result="noise"/>
      <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0.55  0 0 0 0 0.42  0 0 0 0 0.3  0.14 0 0 0 -0.04"/>
    </filter>
    <pattern id="specks" width="180" height="180" patternUnits="userSpaceOnUse">${SPECKS}</pattern>
    <filter id="bgBlur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="34"/></filter>
    <filter id="softBlur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="40"/></filter>
    <filter id="photoSoft" x="0" y="0" width="100%" height="100%"><feGaussianBlur stdDeviation="1.6"/></filter>
    <linearGradient id="photoFade" gradientUnits="userSpaceOnUse" x1="0" y1="560" x2="0" y2="820">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#000000"/>
    </linearGradient>
    <mask id="photoMask" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}">
      <rect width="${W}" height="${H}" fill="url(#photoFade)"/>
    </mask>
    <linearGradient id="coverTopShade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#140B07" stop-opacity="0.5"/>
      <stop offset="1" stop-color="#140B07" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="coverTextShade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#140B07" stop-opacity="0"/>
      <stop offset="0.14" stop-color="#140B07" stop-opacity="0.7"/>
      <stop offset="0.28" stop-color="#140B07" stop-opacity="0.9"/>
      <stop offset="1" stop-color="#3A0A0C" stop-opacity="0.96"/>
    </linearGradient>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="130%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="14"/>
      <feOffset dy="12" result="o"/>
      <feComponentTransfer><feFuncA type="linear" slope="0.22"/></feComponentTransfer>
      <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <linearGradient id="coverShade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#140B07" stop-opacity="0.78"/>
      <stop offset="0.55" stop-color="#1A0D08" stop-opacity="0.62"/>
      <stop offset="1" stop-color="#6E0B10" stop-opacity="0.88"/>
    </linearGradient>
    <linearGradient id="warmScene" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#F0592A"/>
      <stop offset="0.5" stop-color="#C21E1E"/>
      <stop offset="1" stop-color="#5A0E0E"/>
    </linearGradient>
    <pattern id="stripes" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
      <rect width="9" height="22" fill="#FFFFFF" fill-opacity="0.07"/>
    </pattern>
  </defs>`;
}

function paperBackground() {
  return `<rect width="${W}" height="${H}" fill="${C.paper}"/>
  <rect width="${W}" height="${H}" filter="url(#fiber)"/>
  <rect width="${W}" height="${H}" fill="url(#specks)"/>`;
}

function photoBackground(productImage) {
  if (!productImage) return sceneBackground();
  return `<rect width="${W}" height="${H}" fill="#2A1712"/>
  <image href="${productImage}" x="-160" y="-160" width="${W + 320}" height="${H + 320}" preserveAspectRatio="xMidYMid slice" filter="url(#bgBlur)"/>
  <rect width="${W}" height="${H}" fill="url(#coverShade)"/>
  <rect width="${W}" height="${H}" fill="url(#specks)" opacity="0.6"/>`;
}

const COVER_SHADE_TOP = 600;

function coverPhotoBackground(productImage) {
  if (!productImage) return sceneBackground();
  return `<rect width="${W}" height="${H}" fill="#2A1712"/>
  <image href="${productImage}" x="-160" y="-160" width="${W + 320}" height="${H + 320}" preserveAspectRatio="xMidYMid slice" filter="url(#bgBlur)"/>
  <image href="${productImage}" x="0" y="0" width="${W}" height="${W}" preserveAspectRatio="xMidYMid meet" filter="url(#photoSoft)" mask="url(#photoMask)"/>
  <rect width="${W}" height="240" fill="url(#coverTopShade)"/>
  <rect y="${COVER_SHADE_TOP}" width="${W}" height="${H - COVER_SHADE_TOP}" fill="url(#coverTextShade)"/>`;
}

function sceneBackground() {
  const bokeh = [
    [180, 260, 160, 0.14],
    [900, 180, 210, 0.1],
    [820, 820, 260, 0.08],
    [140, 1080, 220, 0.1],
    [560, 520, 120, 0.07],
  ]
    .map(([cx, cy, r, o]) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#FFE2B8" fill-opacity="${o}" filter="url(#softBlur)"/>`)
    .join("\n  ");
  return `<rect width="${W}" height="${H}" fill="url(#warmScene)"/>
  ${bokeh}
  <rect width="${W}" height="${H}" fill="#1A0B08" fill-opacity="0.28"/>
  <rect width="${W}" height="${H}" fill="url(#specks)" opacity="0.5"/>`;
}

function headerBand({ eyebrow, title }) {
  const titleLines = clampLines(wrapJapaneseText(title || "", 16), 2);
  const size = titleLines.length > 1 ? 50 : 58;
  const height = titleLines.length > 1 ? 250 : 196;
  const titles = titleLines
    .map((line, i) => t({ x: M, y: 150 + i * (size + 12), size, weight: 900, fill: C.white, spacing: -0.01, content: escapeXml(line) }))
    .join("\n  ");
  return {
    svg: `<rect width="${W}" height="${height}" fill="${C.red}"/>
  <rect width="${W}" height="${height}" fill="url(#stripes)"/>
  <rect y="${height}" width="${W}" height="8" fill="${C.yellow}"/>
  ${t({ x: M, y: 84, size: 26, weight: 900, fill: C.yellow, spacing: 0.18, content: escapeXml(eyebrow || "") })}
  ${titles}`,
    bottom: height + 8,
  };
}

function footer(label, { dark = false, arrow = false } = {}) {
  const fill = dark ? C.white : C.muted;
  const parts = [];
  if (label) parts.push(t({ x: M, y: 1300, size: 26, weight: 700, fill, opacity: dark ? 0.85 : undefined, content: escapeXml(label) }));
  if (arrow) {
    parts.push(`<g stroke="${fill}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none">
    <line x1="${W - M - 84}" y1="1291" x2="${W - M}" y2="1291"/>
    <polyline points="${W - M - 22},1271 ${W - M},1291 ${W - M - 22},1311"/>
  </g>`);
  }
  return parts.join("\n  ");
}

function prLabel(dark) {
  const stroke = dark ? C.white : C.muted;
  const x = W - M;
  return `<rect x="${x - 76}" y="84" width="76" height="44" rx="6" fill="${dark ? "#140B07" : "none"}"${dark ? ' fill-opacity="0.45"' : ""} stroke="${stroke}" stroke-opacity="0.75" stroke-width="2"/>
  ${t({ x: x - 38, y: 116, size: 26, weight: 700, fill: stroke, anchor: "middle", opacity: 0.85, content: "PR" })}`;
}

function tag(text, x, y, { fill = C.yellow, color = C.ink, size = 34 } = {}) {
  const w = estimateTextWidth(text, size) + 44;
  return {
    svg: `<rect x="${x}" y="${y}" width="${w.toFixed(0)}" height="${size + 30}" rx="6" fill="${fill}"/>
  ${t({ x: x + 22, y: y + size + 6, size, weight: 900, fill: color, content: escapeXml(text) })}`,
    width: w,
  };
}

/* ---------- pop accents (max one per page) ---------- */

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

function handCircle(cx, cy, rx, ry, color = C.red) {
  const pts = [];
  const turns = 1.12;
  const steps = 40;
  for (let i = 0; i <= steps; i += 1) {
    const a = -Math.PI * 0.62 + (Math.PI * 2 * turns * i) / steps;
    const wobble = 1 + 0.035 * Math.sin(i * 1.7) + 0.02 * (i / steps);
    pts.push([cx + rx * wobble * Math.cos(a), cy + ry * wobble * Math.sin(a)]);
  }
  const d = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" transform="rotate(-4 ${cx} ${cy})"/>`;
}

function priceTag(x, y, text, { rotate = -5 } = {}) {
  const size = 32;
  const w = estimateTextWidth(text, size) + 96;
  const h = 70;
  return `<g transform="rotate(${rotate} ${x} ${y + h / 2})">
    <path d="M${x} ${y + h / 2} L${x + 34} ${y} H${x + w} a8 8 0 0 1 8 8 V${y + h - 8} a8 8 0 0 1 -8 8 H${x + 34} Z" fill="${C.yellow}" stroke="${C.ink}" stroke-width="3" stroke-linejoin="round"/>
    <circle cx="${x + 30}" cy="${y + h / 2}" r="8" fill="${C.paper}" stroke="${C.ink}" stroke-width="3"/>
    ${t({ x: x + 56, y: y + h / 2 + 11, size, weight: 900, fill: C.ink, content: escapeXml(text) })}
  </g>`;
}

function cornerRibbon(x, y, text) {
  const size = 30;
  return `<g transform="translate(${x} ${y})">
    <polygon points="0,96 96,0 190,0 0,190" fill="${C.red}"/>
    <polygon points="0,190 190,0 190,12 12,190" fill="${C.deepRed}"/>
    ${t({ x: 0, y: 10, size, weight: 900, fill: C.white, anchor: "middle", transform: "translate(72 84) rotate(-45)", content: escapeXml(text) })}
  </g>`;
}

function speechBubble(cx, y, text, { fill = C.yellow, color = C.ink, size = 38, tail = "down" } = {}) {
  const w = estimateTextWidth(text, size) + 80;
  const h = size + 46;
  const x = cx - w / 2;
  const [baseL, tipX, baseR] = tail === "down" ? [cx - 22, cx, cx + 22] : [x + 44, x + 30, x + 80];
  const tailPath = `M${baseL} ${y + h - 2} L${tipX} ${y + h + 30} L${baseR} ${y + h - 2}`;
  return `<g>
    <rect x="${x.toFixed(0)}" y="${y}" width="${w.toFixed(0)}" height="${h}" rx="${h / 2}" fill="${fill}" stroke="${C.ink}" stroke-width="3"/>
    <path d="${tailPath}" fill="${fill}" stroke="${C.ink}" stroke-width="3" stroke-linejoin="round"/>
    <rect x="${baseL + 2}" y="${y + h - 8}" width="${baseR - baseL - 4}" height="7" fill="${fill}"/>
    ${t({ x: cx, y: y + h / 2 + size * 0.36, size, weight: 900, fill: color, anchor: "middle", content: escapeXml(text) })}
  </g>`;
}

/* ---------- small components ---------- */

function starPath(cx, cy, r) {
  const pts = [];
  for (let i = 0; i < 10; i += 1) {
    const rad = i % 2 === 0 ? r : r * 0.45;
    const a = -Math.PI / 2 + (Math.PI * i) / 5;
    pts.push(`${(cx + rad * Math.cos(a)).toFixed(1)},${(cy + rad * Math.sin(a)).toFixed(1)}`);
  }
  return pts.join(" ");
}

function starRow(x, y, rating, size = 56, id = "rate") {
  const gap = 10;
  const fillWidth = Math.max(0, Math.min(5, Number(rating) || 0));
  const full = Math.floor(fillWidth);
  const width = full * (size + gap) + (fillWidth - full) * size;
  const stars = Array.from({ length: 5 }, (_, i) => starPath(x + size / 2 + i * (size + gap), y + size / 2, size / 2));
  return `<clipPath id="${id}"><rect x="${x}" y="${y - 4}" width="${width.toFixed(1)}" height="${size + 8}"/></clipPath>
  ${stars.map((p) => `<polygon points="${p}" fill="${C.line}"/>`).join("")}
  <g clip-path="url(#${id})">${stars.map((p) => `<polygon points="${p}" fill="${C.star}"/>`).join("")}</g>`;
}

function checkRow(x, y, text, { size = 36, dark = false } = {}) {
  const lines = clampLines(wrapJapaneseText(text, 21), 2);
  const box = `<rect x="${x}" y="${y - 38}" width="48" height="48" rx="8" fill="${C.red}"/>
  <polyline points="${x + 11},${y - 14} ${x + 21},${y - 4} ${x + 38},${y - 26}" fill="none" stroke="${C.white}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`;
  const texts = lines
    .map((line, i) => t({ x: x + 72, y: y + i * (size + 14), size, weight: 700, fill: dark ? C.white : C.ink, content: escapeXml(line) }))
    .join("\n  ");
  return { svg: `${box}\n  ${texts}`, height: lines.length * (size + 14) };
}

function card(x, y, w, h, { fill = C.white, rx = 24, shadow = true } = {}) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}"${shadow ? ' filter="url(#shadow)"' : ""}/>`;
}

function tableRows(x, y, w, rows, { rowH = 92, labelSize = 32, valueSize = 40 } = {}) {
  const parts = [];
  rows.forEach((row, i) => {
    const top = y + i * rowH;
    if (row.highlight) parts.push(`<rect x="${x}" y="${top}" width="${w}" height="${rowH}" fill="${C.cream}"/>`);
    if (i > 0) parts.push(`<line x1="${x + 28}" y1="${top}" x2="${x + w - 28}" y2="${top}" stroke="${C.line}" stroke-width="2"/>`);
    parts.push(
      t({ x: x + 32, y: top + rowH / 2 + labelSize * 0.36, size: labelSize, weight: 700, fill: C.sub, content: escapeXml(row.label) }),
      t({
        x: x + w - 32,
        y: top + rowH / 2 + valueSize * 0.36,
        size: row.highlight ? valueSize + 8 : valueSize,
        weight: 900,
        fill: row.highlight ? C.red : C.ink,
        anchor: "end",
        content: escapeXml(row.value),
      })
    );
  });
  return parts.join("\n  ");
}

function chips(x, y, labels, { size = 28, dark = false } = {}) {
  let cursor = x;
  return labels
    .filter(Boolean)
    .map((label) => {
      const w = estimateTextWidth(label, size) + 44;
      const svg = `<rect x="${cursor.toFixed(0)}" y="${y}" width="${w.toFixed(0)}" height="${size + 28}" rx="${(size + 28) / 2}" fill="${dark ? "#FFFFFF" : C.cream}" fill-opacity="${dark ? 0.14 : 1}" stroke="${dark ? C.white : C.red}" stroke-opacity="${dark ? 0.5 : 1}" stroke-width="2"/>
  ${t({ x: cursor + 22, y: y + size + 4, size, weight: 900, fill: dark ? C.white : C.red, content: escapeXml(label) })}`;
      cursor += w + 14;
      return svg;
    })
    .join("\n  ");
}

function bigPrice(x, y, { prefix = "", amount = "", unit = "円", size = 180, color = C.red, base = C.ink, anchor = "start" }) {
  const spans = [
    prefix ? `<tspan font-size="${Math.round(size * 0.36)}" fill="${base}">${escapeXml(prefix)}</tspan>` : "",
    `<tspan font-size="${size}" fill="${color}">${escapeXml(amount)}</tspan>`,
    unit ? `<tspan font-size="${Math.round(size * 0.42)}" fill="${color}">${escapeXml(unit)}</tspan>` : "",
  ].join("");
  return t({ x, y, size, weight: 900, anchor, spacing: -0.02, content: spans });
}

function priceWidth(prefix, amount, unit, size) {
  return (
    estimateTextWidth(prefix, size * 0.36) + estimateTextWidth(amount, size, -0.02) + estimateTextWidth(unit, size * 0.42)
  );
}

/* ---------- page builders ---------- */

function buildAffiliateCover(s, ctx) {
  const photo = Boolean(ctx.productImage);
  const L = photo
    ? { kickerY: COVER_SHADE_TOP + 120, hookTop: COVER_SHADE_TOP + 200, hookMax: [96, 96, 72], burst: [W - 175, 640, 112], factsY: 1080, factsH: 150 }
    : { kickerY: 150, hookTop: 330, hookMax: [132, 132, 132], burst: [W - 210, 790, 150], factsY: 1010, factsH: 190 };
  const parts = [coverPhotoBackground(ctx.productImage), prLabel(true)];
  if (s.kicker) parts.push(tag(s.kicker, M, L.kickerY).svg);

  const lines = clampLines(String(s.hook || "").split(/\n/).filter(Boolean), 3);
  const size = fitSize(lines, L.hookMax[Math.max(lines.length, 1) - 1], photo ? 60 : 80);
  lines.forEach((line, i) => {
    parts.push(
      t({ x: M, y: L.hookTop + size + i * size * 1.22, size, weight: 900, fill: C.white, spacing: -0.02, content: colorRuns(line, { base: C.white, emph: C.yellow, marker: s.marker }) })
    );
  });

  if (s.burst?.main) {
    const [cx, cy, r] = L.burst;
    parts.push(starburst(cx, cy, { top: s.burst.top, main: s.burst.main, r }));
  }

  const facts = (s.facts || []).slice(0, 3);
  if (facts.length > 0) {
    const gap = 16;
    const bw = (CW - gap * (facts.length - 1)) / facts.length;
    const top = L.factsY;
    facts.forEach((f, i) => {
      const x = M + i * (bw + gap);
      const valueSize = Math.min(48, Math.floor((bw - 40) / Math.max(estimateTextWidth(f.value, 1), 0.01)));
      parts.push(
        `<rect x="${x.toFixed(0)}" y="${top}" width="${bw.toFixed(0)}" height="${L.factsH}" rx="18" fill="#FFFFFF" fill-opacity="0.12" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="2"/>`,
        t({ x: x + bw / 2, y: top + L.factsH * 0.34, size: 26, weight: 700, fill: C.white, anchor: "middle", opacity: 0.8, content: escapeXml(f.label) }),
        t({ x: x + bw / 2, y: top + L.factsH * 0.34 + 74, size: valueSize, weight: 900, fill: C.white, anchor: "middle", spacing: -0.02, content: escapeXml(f.value) })
      );
    });
  }

  parts.push(footer(ctx.footerLabel, { dark: true, arrow: true }));
  return parts;
}

function buildProductPage(s, ctx) {
  const parts = [paperBackground()];
  const band = headerBand({ eyebrow: "ITEM", title: "今回紹介する商品" });
  parts.push(band.svg);

  const size = 660;
  const cardX = (W - size - 60) / 2;
  const cardY = band.bottom + 44;
  parts.push(card(cardX, cardY, size + 60, size + 60, { rx: 28 }));
  if (ctx.productImage) {
    parts.push(
      `<image href="${ctx.productImage}" x="${cardX + 30}" y="${cardY + 30}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid meet"/>`
    );
  }
  if (s.ribbon) parts.push(cornerRibbon(cardX, cardY, s.ribbon));

  let y = cardY + size + 60 + 64;
  const nameLines = clampLines(wrapJapaneseText(s.name || "", 22), 2);
  nameLines.forEach((line, i) => {
    parts.push(t({ x: M, y: y + i * 54, size: 40, weight: 900, content: escapeXml(line) }));
  });
  y += (nameLines.length - 1) * 54 + 48;
  if (s.shop) {
    parts.push(t({ x: M, y, size: 28, weight: 500, fill: C.sub, content: escapeXml(s.shop) }));
    y += 24;
  }
  parts.push(chips(M, Math.min(y + 14, 1210), s.chips || []));
  parts.push(footer(ctx.footerLabel));
  return parts;
}

function buildPricePage(s, ctx) {
  const parts = [paperBackground()];
  const band = headerBand({ eyebrow: "PRICE", title: s.title || "価格とお得さ" });
  parts.push(band.svg);

  let y = band.bottom + 56;
  parts.push(priceTag(M, y, s.tagText || "ポイント込みの実質価格"));
  y += 120;

  const amount = s.effective?.amount || "";
  const prefix = s.prefix ?? "実質";
  const size = Math.min(200, Math.floor(CW / Math.max(priceWidth(prefix, amount, "円", 1), 0.01)));
  parts.push(bigPrice(M - 4, y + size * 0.82, { prefix, amount, size }));
  y += size * 0.82 + 30;
  if (s.lead) {
    parts.push(t({ x: M, y: y + 34, size: 34, weight: 700, fill: C.sub, content: colorRuns(s.lead, { base: C.sub, emph: C.red }) }));
    y += 64;
  }

  const rows = (s.rows || []).slice(0, 5);
  const rowH = rows.length <= 4 ? 108 : 96;
  const tableY = y + 30;
  parts.push(card(M, tableY, CW, rows.length * rowH, { rx: 22 }));
  parts.push(tableRows(M, tableY, CW, rows, { rowH }));
  y = tableY + rows.length * rowH + 52;

  wrapSentences(s.note || "", 34)
    .slice(0, 3)
    .forEach((line, i) => {
      parts.push(t({ x: M, y: y + i * 40, size: 26, weight: 500, fill: C.muted, content: escapeXml(line) }));
    });

  parts.push(footer(ctx.footerLabel));
  return parts;
}

function buildReviewPage(s, ctx) {
  const parts = [paperBackground()];
  const band = headerBand({ eyebrow: "REVIEW", title: "口コミ評価とこんな人向け" });
  parts.push(band.svg);

  const top = band.bottom + 40;
  const ratingH = 320;
  parts.push(card(M, top, CW, ratingH));
  const rating = Number(s.rating) || 0;
  if (rating > 0) {
    const ratingText = rating.toFixed(2).replace(/0$/, "");
    const numW = estimateTextWidth(ratingText, 120, -0.02);
    const numX = M + 70;
    parts.push(
      t({ x: M + 44, y: top + 58, size: 28, weight: 700, fill: C.sub, content: "レビュー平均" }),
      t({ x: numX, y: top + 196, size: 120, weight: 900, fill: C.red, spacing: -0.02, content: escapeXml(ratingText) }),
      t({ x: numX + numW + 46, y: top + 196, size: 44, weight: 900, fill: C.sub, content: "/ 5" }),
      handCircle(numX + numW / 2, top + 152, numW / 2 + 30, 66),
      starRow(M + 52, top + 248, rating, 44, "ratingClip")
    );
  }
  if (s.count) {
    parts.push(
      `<line x1="${M + CW * 0.6}" y1="${top + 50}" x2="${M + CW * 0.6}" y2="${top + ratingH - 50}" stroke="${C.line}" stroke-width="2"/>`,
      t({ x: M + CW - 44, y: top + 120, size: 28, weight: 700, fill: C.sub, anchor: "end", content: "レビュー件数" }),
      t({ x: M + CW - 44, y: top + 210, size: 74, weight: 900, fill: C.ink, anchor: "end", spacing: -0.02, content: colorRuns(s.count, { base: C.ink, emph: C.ink }) })
    );
  }

  const y = top + ratingH + 36;
  const pre = (s.precheck || []).slice(0, 3);
  const preH = 150;
  const by = 1240 - preH;
  const checks = (s.checks || []).slice(0, 3);
  if (checks.length > 0) {
    const h = (pre.length > 0 ? by - 36 : 1240) - y;
    const rows = checks.map((c) => checkRow(M + 40, 0, c, { size: 38 }));
    const used = rows.reduce((sum, r) => sum + r.height, 0);
    const gap = Math.max(28, (h - 150 - used) / Math.max(rows.length, 1));
    let cy = y + 130 + gap / 2;
    const rowsSvg = checks.map((c, i) => {
      const row = checkRow(M + 40, cy, c, { size: 38 });
      cy += rows[i].height + gap;
      return row.svg;
    });
    parts.push(
      card(M, y, CW, h),
      `<rect x="${M + 40}" y="${y + 44}" width="10" height="44" fill="${C.red}"/>`,
      t({ x: M + 66, y: y + 80, size: 40, weight: 900, content: "こんな人に向いています" }),
      ...rowsSvg
    );
  }

  if (pre.length > 0) {
    const h = preH;
    parts.push(
      `<rect x="${M}" y="${by}" width="${CW}" height="${h}" rx="20" fill="${C.ink}"/>`,
      t({ x: M + 36, y: by + 54, size: 28, weight: 900, fill: C.yellow, content: "購入前にチェック" }),
      t({ x: M + 36, y: by + 112, size: 34, weight: 700, fill: C.white, content: escapeXml(pre.join(" ／ ")) })
    );
  }

  parts.push(footer(ctx.footerLabel));
  return parts;
}

function buildAffiliateCta(s, ctx) {
  const parts = [photoBackground(ctx.productImage)];
  parts.push(tag(s.kicker || "最後に", M, 140).svg);

  const lines = String(s.headline || "").split(/\n/).filter(Boolean).slice(0, 2);
  const size = fitSize(lines, 100, 70);
  lines.forEach((line, i) => {
    parts.push(
      t({ x: M, y: 260 + size + i * size * 1.22, size, weight: 900, fill: C.white, spacing: -0.02, content: colorRuns(line, { base: C.white, emph: C.yellow, marker: s.marker }) })
    );
  });

  const cardY = 560;
  const cardH = 400;
  parts.push(card(M, cardY, CW, cardH, { rx: 28 }));
  let textX = M + 48;
  if (ctx.productImage) {
    parts.push(
      `<rect x="${M + 32}" y="${cardY + 32}" width="336" height="336" rx="20" fill="${C.cream}"/>`,
      `<image href="${ctx.productImage}" x="${M + 44}" y="${cardY + 44}" width="312" height="312" preserveAspectRatio="xMidYMid meet"/>`
    );
    textX = M + 400;
  }
  const textW = M + CW - 40 - textX;
  const amount = s.effective?.amount || "";
  const prefix = s.prefix ?? "実質";
  const priceSize = Math.min(110, Math.floor(textW / Math.max(priceWidth(prefix, amount, "円", 1), 0.01)));
  parts.push(bigPrice(textX, cardY + 60 + priceSize * 0.85, { prefix, amount, size: priceSize }));
  (s.lines || []).slice(0, 3).forEach((line, i) => {
    parts.push(
      t({ x: textX, y: cardY + 60 + priceSize + 56 + i * 52, size: 32, weight: 700, fill: C.sub, content: colorRuns(line, { base: C.sub, emph: C.ink }) })
    );
  });

  if (s.bubble) parts.push(speechBubble(W / 2, 1020, s.bubble));
  if (s.note) parts.push(t({ x: M, y: 1210, size: 26, weight: 500, fill: C.white, opacity: 0.8, content: escapeXml(s.note) }));
  parts.push(footer(ctx.footerLabel, { dark: true }));
  return parts;
}

function buildValueCover(s, ctx) {
  const parts = [sceneBackground()];
  if (s.kicker) parts.push(tag(s.kicker, M, 150).svg);
  if (s.bubble) parts.push(speechBubble(W - M - estimateTextWidth(s.bubble, 34) / 2 - 40, 96, s.bubble, { fill: C.white, color: C.red, size: 34, tail: "left" }));

  const lines = clampLines(String(s.hook || "").split(/\n/).filter(Boolean), 3);
  const size = fitSize(lines, 132, 80);
  lines.forEach((line, i) => {
    parts.push(
      t({ x: M, y: 320 + size + i * size * 1.22, size, weight: 900, fill: C.white, spacing: -0.02, content: colorRuns(line, { base: C.white, emph: C.yellow, marker: s.marker }) })
    );
  });

  const toc = (s.toc || []).slice(0, 3);
  if (toc.length > 0) {
    const y = 820;
    const h = 92 + toc.length * 86;
    parts.push(
      `<rect x="${M}" y="${y}" width="${CW}" height="${h}" rx="22" fill="#FFFFFF" fill-opacity="0.13" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="2"/>`,
      t({ x: M + 36, y: y + 60, size: 28, weight: 900, fill: C.yellow, content: "この投稿でわかること" })
    );
    toc.forEach((item, i) => {
      const ry = y + 132 + i * 86;
      parts.push(
        t({ x: M + 36, y: ry, size: 40, weight: 900, fill: C.yellow, content: String(i + 1).padStart(2, "0") }),
        t({ x: M + 116, y: ry, size: 40, weight: 700, fill: C.white, content: escapeXml(clampLines(wrapJapaneseText(item, 19), 1)[0]) })
      );
    });
  }

  parts.push(footer(ctx.footerLabel, { dark: true, arrow: true }));
  return parts;
}

function buildValuePoint(s, ctx) {
  const parts = [paperBackground()];
  const number = String(s.number ?? ctx.index).padStart(2, "0");
  const band = headerBand({ eyebrow: `POINT ${number}`, title: s.heading });
  parts.push(band.svg);

  let y = band.bottom + 40;
  if (s.figure) {
    const runs = splitEmphasisRuns(s.figure);
    const scale = (r) => (r.emphasis ? 1 : /^[\s−\-+×÷=→/]+$/.test(r.text) ? 0.8 : 0.5);
    const unit = runs.reduce((sum, r) => sum + estimateTextWidth(r.text, scale(r), -0.01), 0) || 1;
    const maxW = s.circle ? CW - 150 : CW - 40;
    const size = Math.max(72, Math.min(150, Math.floor(maxW / unit)));
    const width = unit * size;
    const x = s.circle ? (W - width) / 2 : M;
    const spans = runs
      .map((r) => `<tspan font-size="${Math.round(size * scale(r))}" fill="${r.emphasis ? C.red : C.ink}">${escapeXml(r.text)}</tspan>`)
      .join("");
    const top = s.circle ? y + 24 : y;
    parts.push(t({ x, y: top + size * 0.9, size, weight: 900, spacing: -0.01, content: spans }));
    if (s.circle) parts.push(handCircle(x + width / 2, top + size * 0.55, width / 2 + 44, size * 0.7));
    y = top + size + (s.circle ? 60 : 36);
  }

  const noteLines = wrapSentences(s.note || "", 23).slice(0, 3);
  noteLines.forEach((line, i) => {
    parts.push(t({ x: M, y: y + 40 + i * 58, size: 38, weight: 500, fill: C.ink, content: escapeXml(line) }));
  });
  y += noteLines.length > 0 ? 40 + (noteLines.length - 1) * 58 + 40 : 0;

  const tipLines = s.tip ? clampLines(wrapJapaneseText(s.tip, 24), 2) : [];
  const tipH = tipLines.length > 0 ? 70 + tipLines.length * 46 : 0;
  const tipY = 1240 - tipH;
  const rows = (s.rows || []).slice(0, 4);
  if (rows.length > 0) {
    const room = (tipH ? tipY - 36 : 1240) - y;
    const fit = rows.slice(0, Math.max(1, Math.floor(room / 80)));
    const rowH = Math.min(140, Math.floor(room / fit.length));
    parts.push(card(M, y, CW, fit.length * rowH, { rx: 22 }));
    parts.push(tableRows(M, y, CW, fit, { rowH, labelSize: rowH > 110 ? 34 : 30, valueSize: rowH > 110 ? 44 : 34 }));
    y += fit.length * rowH + 36;
  }

  if (tipLines.length > 0) {
    const by = rows.length > 0 ? tipY : Math.min(y, tipY);
    parts.push(
      `<rect x="${M}" y="${by}" width="${CW}" height="${tipH}" rx="18" fill="${C.cream}" stroke="${C.orange}" stroke-width="3"/>`,
      t({ x: M + 32, y: by + 50, size: 28, weight: 900, fill: C.orange, content: "ワンポイント" }),
      ...tipLines.map((line, i) => t({ x: M + 32, y: by + 98 + i * 46, size: 32, weight: 700, content: escapeXml(line) }))
    );
  }

  parts.push(footer(ctx.footerLabel));
  return parts;
}

function buildValueCta(s, ctx) {
  const parts = [paperBackground()];
  const band = headerBand({ eyebrow: "SUMMARY", title: "まとめ" });
  parts.push(band.svg);

  let y = band.bottom + 40;
  (s.recap || []).slice(0, 3).forEach((item, i) => {
    const h = 186;
    parts.push(
      card(M, y, CW, h),
      `<circle cx="${M + 74}" cy="${y + h / 2}" r="42" fill="${C.red}"/>`,
      t({ x: M + 74, y: y + h / 2 + 15, size: 40, weight: 900, fill: C.white, anchor: "middle", content: String(i + 1) }),
      t({ x: M + 144, y: y + 80, size: 44, weight: 900, content: escapeXml(clampLines(wrapJapaneseText(item.heading || item, 16), 1)[0]) }),
      t({ x: M + 144, y: y + 134, size: 30, weight: 500, fill: C.sub, content: escapeXml(clampLines(wrapJapaneseText(item.sub || "", 25), 1)[0]) })
    );
    y += h + 24;
  });

  const bandY = 1010;
  if (s.bubble) parts.push(speechBubble(W / 2, bandY - 112, s.bubble, { size: 34 }));
  const lines = wrapJapaneseText(s.band || "", 19).slice(0, 2);
  parts.push(`<rect x="${M}" y="${bandY}" width="${CW}" height="${60 + lines.length * 64}" rx="20" fill="${C.ink}"/>`);
  lines.forEach((line, i) => {
    parts.push(t({ x: W / 2, y: bandY + 76 + i * 64, size: 44, weight: 900, fill: C.white, anchor: "middle", content: escapeXml(line) }));
  });
  parts.push(footer(ctx.footerLabel));
  return parts;
}

/**
 * Convert legacy { title, badge, bullets, highlight } slides into point slides.
 */
export function normalizeSlide(slide = {}) {
  if (slide.type) return slide;
  const bullets = Array.isArray(slide.bullets) ? slide.bullets.filter(Boolean) : [];
  return {
    type: "point",
    heading: slide.title || slide.heading || "",
    figure: slide.figure || "",
    note: slide.note || [...bullets, slide.highlight].filter(Boolean).join("。"),
  };
}

const BUILDERS = {
  affiliate: {
    cover: buildAffiliateCover,
    product: buildProductPage,
    price: buildPricePage,
    review: buildReviewPage,
    cta: buildAffiliateCta,
    point: buildValuePoint,
  },
  value: {
    cover: buildValueCover,
    point: buildValuePoint,
    cta: buildValueCta,
  },
};

/**
 * Build a 1080x1350 (4:5) LP-style SVG card for the given slide type.
 */
export function buildCardSvg({
  slide = {},
  index = 0,
  slot = "value",
  brandName = "",
  themeName = "くらしお得ラボ",
  productImage = "",
} = {}) {
  const footerLabel = String(brandName || themeName || "").slice(0, 28);
  const normalized = normalizeSlide(slide);
  const table = BUILDERS[slot === "affiliate" ? "affiliate" : "value"];
  const builder = table[normalized.type] || buildValuePoint;
  const parts = builder(normalized, { index, footerLabel, productImage });

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  ${defs()}
  ${parts.filter(Boolean).join("\n  ")}
</svg>`;
}

/**
 * Convert image bytes (PNG/JPEG/GIF) into a data URI usable inside the SVG, or "" if unsupported.
 */
export function imageBufferToDataUri(buffer) {
  if (!buffer || buffer.length < 8) return "";
  const b = buffer;
  let mime = "";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) mime = "image/png";
  else if (b[0] === 0xff && b[1] === 0xd8) mime = "image/jpeg";
  else if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) mime = "image/gif";
  if (!mime) return "";
  return `data:${mime};base64,${Buffer.from(b).toString("base64")}`;
}

/**
 * Download a product image and return it as a data URI ("" on any failure).
 */
export async function fetchImageDataUri(url, { fetchFn = fetch, timeoutMs = 10000 } = {}) {
  if (!url) return "";
  try {
    const res = await fetchFn(url, {
      headers: { Accept: "image/jpeg,image/png;q=0.9,*/*;q=0.5" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return "";
    return imageBufferToDataUri(Buffer.from(await res.arrayBuffer()));
  } catch {
    return "";
  }
}

/**
 * Render carousel slides to 1080x1350 PNG files via @resvg/resvg-js.
 */
export async function renderCarouselCards({
  slides = [],
  slot = "value",
  brandName = "",
  themeName = "くらしお得ラボ",
  productImage = "",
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
      index: i,
      slot,
      brandName,
      themeName,
      productImage,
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
 * Remove YYYYMMDD-*.png files older than maxAgeDays directly in outputDir.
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
 * Build public HTTPS URLs for rendered carousel PNGs.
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
