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
    <filter id="softBlur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="40"/></filter>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="130%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="14"/>
      <feOffset dy="12" result="o"/>
      <feComponentTransfer><feFuncA type="linear" slope="0.22"/></feComponentTransfer>
      <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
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

function paperBackground() {
  return `<rect width="${W}" height="${H}" fill="${C.paper}"/>
  <rect width="${W}" height="${H}" filter="url(#fiber)"/>
  <rect width="${W}" height="${H}" fill="url(#specks)"/>`;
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

function coverBackground() {
  return `${sceneBackground()}
  <rect width="${W}" height="${H}" filter="url(#fiber)" opacity="0.9"/>`;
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

function buildOutlinedText({ x, y, size, weight = 900, fill = C.white, stroke = "#231815", strokeWidth = 10, spacing = -0.02, anchor = "start", content }) {
  const ls = spacing ? ` letter-spacing="${(spacing * size).toFixed(1)}"` : "";
  return `<text x="${x}" y="${y}" font-family="${FONT_FAMILY}" font-size="${size}" font-weight="${weight}" fill="${stroke}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round" text-anchor="${anchor}"${ls}>${content}</text>
  <text x="${x}" y="${y}" font-family="${FONT_FAMILY}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${ls}>${content}</text>`;
}

function buildAffiliateCover(s, ctx) {
  const parts = [popCoverBackground()];

  // Top-right pop PR pill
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

  // Basic info flyer badges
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

  // Lower area: Block 1 (Merits) & Block 2 (Target / Fit Checks) filling up to y=1262
  const footerTop = 1282;
  const availableH = footerTop - 18 - cursorY;
  const merits = (s.merits || []).slice(0, 2);
  const fitChecks = (s.fitChecks || []).slice(0, 3);

  if (merits.length > 0 && fitChecks.length > 0) {
    const gapBetween = 18;
    const meritsH = Math.min(256, Math.max(190, Math.round(availableH * 0.46)));
    const fitsH = Math.max(210, availableH - meritsH - gapBetween);

    // Block 1: Merits card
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

    // Block 2: Target / FitChecks card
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

  // Sleek bottom brand bar
  parts.push(
    `<rect x="0" y="${footerTop}" width="${W}" height="${H - footerTop}" fill="#140806" fill-opacity="0.78"/>`,
    t({ x: W / 2, y: footerTop + 44, size: 26, weight: 900, fill: C.yellow, anchor: "middle", content: escapeXml(ctx.footerLabel || "くらしお得ラボ") })
  );

  return parts;
}

function buildProductPage(s, ctx) {
  const L = { kickerY: 150, nameTop: 330, nameMax: 84, burst: [W - 210, 790, 150], factsY: 1010, factsH: 190 };
  const parts = [coverBackground()];
  if (s.kicker) parts.push(tag(s.kicker, M, L.kickerY).svg);

  const lines = clampLines(wrapJapaneseText(s.name || "", 13), 3).filter((line) => line);
  const size = lines.length > 0 ? fitSize(lines, L.nameMax, 52) : 52;
  lines.forEach((line, i) => {
    parts.push(
      t({
        x: M,
        y: L.nameTop + size + i * size * 1.22,
        size,
        weight: 900,
        fill: C.white,
        spacing: -0.02,
        content: escapeXml(line),
      })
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
    facts.forEach((fact, i) => {
      const x = M + i * (bw + gap);
      const valueSize = Math.min(48, Math.floor((bw - 40) / Math.max(estimateTextWidth(fact.value, 1), 0.01)));
      parts.push(
        `<rect x="${x.toFixed(0)}" y="${top}" width="${bw.toFixed(0)}" height="${L.factsH}" rx="18" fill="#FFFFFF" fill-opacity="0.12" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="2"/>`,
        t({ x: x + bw / 2, y: top + L.factsH * 0.34, size: 26, weight: 700, fill: C.white, anchor: "middle", opacity: 0.8, content: escapeXml(fact.label) }),
        t({ x: x + bw / 2, y: top + L.factsH * 0.34 + 74, size: valueSize, weight: 900, fill: C.white, anchor: "middle", spacing: -0.02, content: escapeXml(fact.value) })
      );
    });
  }

  parts.push(footer(ctx.footerLabel, { dark: true, arrow: true }));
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
  const parts = [sceneBackground()];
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
  const textX = M + 48;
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
} = {}) {
  const footerLabel = String(brandName || themeName || "").slice(0, 28);
  const normalized = normalizeSlide(slide);
  const table = BUILDERS[slot === "affiliate" ? "affiliate" : "value"];
  const builder = table[normalized.type] || buildValuePoint;
  const parts = builder(normalized, { index, footerLabel });

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  ${defs()}
  ${parts.filter(Boolean).join("\n  ")}
</svg>`;
}

/**
 * Render carousel slides to 1080x1350 PNG files via @resvg/resvg-js.
 */
export async function renderCarouselCards({
  slides = [],
  slot = "value",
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
      index: i,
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
