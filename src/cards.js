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
const MARGIN = 96;
const CONTENT_W = W - MARGIN * 2;

const PALETTE = {
  bg: "#F8F5EE",
  ink: "#1B1B1B",
  body: "#3D3D3D",
  muted: "#8C877C",
  rule: "#DDD7CA",
  accent: "#D8262E",
  marker: "#FFE14A",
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

function fitFontSize(lines, { max, min, width = CONTENT_W, letterSpacingEm = 0 }) {
  const widest = Math.max(...lines.map((l) => estimateTextWidth(l, 1, letterSpacingEm)), 1);
  return Math.max(min, Math.min(max, Math.floor(width / widest)));
}

function splitHeadline(text, maxCols) {
  return String(text || "")
    .split(/\r?\n/)
    .flatMap((line) => (weightedLength(line.trim()) > maxCols ? wrapJapaneseText(line, maxCols) : [line.trim()]))
    .filter(Boolean);
}

function textEl({ x, y, size, weight = 700, fill = PALETTE.ink, anchor = "start", spacing = 0, content }) {
  const ls = spacing ? ` letter-spacing="${(spacing * size).toFixed(1)}"` : "";
  return `<text x="${x}" y="${y}" font-family="${FONT_FAMILY}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${ls}>${content}</text>`;
}

function emphasisTspans(line, { emphasisFill = PALETTE.accent, plainFill = PALETTE.ink } = {}) {
  return splitEmphasisRuns(line)
    .map((run) => `<tspan fill="${run.emphasis ? emphasisFill : plainFill}">${escapeXml(run.text)}</tspan>`)
    .join("");
}

function markerRect({ line, marker, x, baseline, size, spacing }) {
  if (!marker) return "";
  const idx = line.indexOf(marker);
  let start = 0;
  let text = line;
  if (idx >= 0) {
    start = estimateTextWidth(line.slice(0, idx), size, spacing) + (idx > 0 ? spacing * size : 0);
    text = marker;
  } else if (!marker.includes(line) && !line.includes(marker)) {
    return "";
  }
  const width = estimateTextWidth(text, size, spacing);
  const pad = size * 0.08;
  const top = baseline - size * 0.36;
  const height = size * 0.46;
  return `<rect x="${(x + start - pad).toFixed(1)}" y="${top.toFixed(1)}" width="${(width + pad * 2).toFixed(1)}" height="${height.toFixed(1)}" fill="${PALETTE.marker}"/>`;
}

function footerBrand(label, { y = 1262, size = 28, fill = PALETTE.ink } = {}) {
  if (!label) return "";
  return textEl({ x: MARGIN, y, size, weight: 700, fill, content: escapeXml(label) });
}

function swipeArrow() {
  const y = 1252;
  return `<g stroke="${PALETTE.ink}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none">
    <line x1="${W - MARGIN - 84}" y1="${y}" x2="${W - MARGIN}" y2="${y}"/>
    <polyline points="${W - MARGIN - 22},${y - 20} ${W - MARGIN},${y} ${W - MARGIN - 22},${y + 20}"/>
  </g>`;
}

function prLabel() {
  const x = W - MARGIN;
  return `<rect x="${x - 76}" y="88" width="76" height="44" rx="6" fill="none" stroke="${PALETTE.muted}" stroke-width="2"/>
  ${textEl({ x: x - 38, y: 120, size: 26, weight: 700, fill: PALETTE.muted, anchor: "middle", content: "PR" })}`;
}

function kickerEl(text, y) {
  if (!text) return "";
  return `<rect x="${MARGIN}" y="${y - 30}" width="8" height="38" fill="${PALETTE.accent}"/>
  ${textEl({ x: MARGIN + 26, y, size: 38, weight: 700, fill: PALETTE.accent, content: escapeXml(String(text).slice(0, 20)) })}`;
}

function headlineBlock({ lines, marker, topY, size, weight = 900, spacing = -0.02, lineHeight = 1.28 }) {
  const parts = [];
  let baseline = topY + size;
  for (const line of lines) {
    parts.push(markerRect({ line, marker, x: MARGIN, baseline, size, spacing }));
    parts.push(
      textEl({ x: MARGIN, y: baseline, size, weight, spacing, content: emphasisTspans(line) })
    );
    baseline += size * lineHeight;
  }
  return { svg: parts.filter(Boolean).join("\n  "), bottom: baseline - size * lineHeight + size * 0.25 };
}

function buildCoverSvg(slide, { isAffiliate, footerLabel }) {
  const lines = splitHeadline(slide.hook || slide.title || "", 11).slice(0, 3);
  const size = fitFontSize(lines, { max: 128, min: 76, letterSpacingEm: -0.02 });
  const blockHeight = size * 1.28 * (lines.length - 1) + size;
  const topY = Math.round(640 - blockHeight / 2 - size * 0.1);
  const headline = headlineBlock({ lines, marker: slide.marker, topY, size });

  return [
    isAffiliate ? prLabel() : "",
    kickerEl(slide.kicker, topY - 64),
    headline.svg,
    footerBrand(footerLabel),
    swipeArrow(),
  ];
}

function figureEl(figure, y) {
  const runs = splitEmphasisRuns(figure);
  const sizeFor = (run) => (run.emphasis ? 1 : /^[\s−\-+×÷=→/]+$/.test(run.text) ? 0.8 : 0.5);
  const unitWidth = runs.reduce((sum, r) => sum + estimateTextWidth(r.text, sizeFor(r), -0.01), 0) || 1;
  const size = Math.max(84, Math.min(150, Math.floor(CONTENT_W / unitWidth)));
  const spans = runs
    .map((r) => {
      const fs = Math.round(size * sizeFor(r));
      const fill = r.emphasis ? PALETTE.accent : PALETTE.ink;
      return `<tspan font-size="${fs}" fill="${fill}">${escapeXml(r.text)}</tspan>`;
    })
    .join("");
  return {
    svg: textEl({ x: MARGIN - 4, y: y + size, size, weight: 900, spacing: -0.01, content: spans }),
    bottom: y + size * 1.2,
  };
}

const BODY_TOP = 260;
const BODY_BOTTOM = 1170;

function balanced(parts, contentBottom, { bias = 0.42 } = {}) {
  const free = BODY_BOTTOM - contentBottom;
  const dy = Math.max(0, Math.round(free * bias));
  const svg = parts.filter(Boolean).join("\n  ");
  return dy > 0 ? `<g transform="translate(0 ${dy})">\n  ${svg}\n  </g>` : svg;
}

function buildPointSvg(slide, { index, footerLabel }) {
  const number = String(slide.number ?? index).padStart(2, "0");
  const header = [
    textEl({ x: MARGIN, y: 200, size: 72, weight: 900, fill: PALETTE.accent, content: number }),
    `<line x1="${MARGIN + 116}" y1="176" x2="${W - MARGIN}" y2="176" stroke="${PALETTE.rule}" stroke-width="3"/>`,
  ];

  const body = [];
  const headingLines = splitHeadline(slide.heading, 11).slice(0, 2);
  const headingSize = fitFontSize(headingLines, { max: 88, min: 64, letterSpacingEm: -0.02 });
  const heading = headlineBlock({
    lines: headingLines,
    marker: slide.marker,
    topY: BODY_TOP,
    size: headingSize,
    lineHeight: 1.3,
  });
  body.push(heading.svg);

  let cursor = heading.bottom + 64;
  if (slide.figure) {
    const fig = figureEl(slide.figure, cursor);
    body.push(fig.svg);
    cursor = fig.bottom + 36;
  } else {
    cursor += 16;
  }

  const noteLines = wrapSentences(slide.note || "", 19).slice(0, 4);
  noteLines.forEach((line, i) => {
    body.push(
      textEl({ x: MARGIN, y: cursor + 46 + i * 72, size: 46, weight: 500, fill: PALETTE.body, content: escapeXml(line) })
    );
  });
  const contentBottom = cursor + (noteLines.length > 0 ? 46 + (noteLines.length - 1) * 72 + 16 : 0);

  return [
    ...header,
    balanced(body, contentBottom, { bias: 0.32 }),
    footerBrand(footerLabel, { size: 26, fill: PALETTE.muted }),
  ];
}

function buildCtaSvg(slide, { footerLabel }) {
  const body = [kickerEl(slide.kicker || "まとめ", BODY_TOP)];
  let cursor = BODY_TOP + 24;

  const recap = Array.isArray(slide.recap) ? slide.recap.filter(Boolean).slice(0, 4) : [];
  recap.forEach((item, i) => {
    const y = cursor + 110 + i * 140;
    body.push(
      textEl({ x: MARGIN, y, size: 50, weight: 900, fill: PALETTE.accent, content: String(i + 1).padStart(2, "0") }),
      textEl({ x: MARGIN + 112, y, size: 54, weight: 700, content: escapeXml(wrapJapaneseText(item, 14)[0]) }),
      `<line x1="${MARGIN}" y1="${y + 50}" x2="${W - MARGIN}" y2="${y + 50}" stroke="${PALETTE.rule}" stroke-width="2"/>`
    );
  });
  if (recap.length > 0) cursor += 110 + (recap.length - 1) * 140 + 50;

  if (slide.headline) {
    const lines = splitHeadline(slide.headline, 11).slice(0, 3);
    const size = fitFontSize(lines, { max: 96, min: 68, letterSpacingEm: -0.02 });
    const block = headlineBlock({ lines, marker: slide.marker, topY: cursor + 40, size });
    body.push(block.svg);
    cursor = block.bottom + 24;
  }

  if (slide.note) {
    const noteLines = wrapSentences(slide.note, 21).slice(0, 3);
    noteLines.forEach((line, i) => {
      body.push(
        textEl({ x: MARGIN, y: cursor + 44 + i * 62, size: 40, weight: 500, fill: PALETTE.body, content: escapeXml(line) })
      );
    });
    cursor += 44 + (noteLines.length - 1) * 62 + 16;
  }

  const band = [];
  let bodyLimit = BODY_BOTTOM;
  if (slide.band) {
    const bandLines = wrapJapaneseText(slide.band, 19).slice(0, 2);
    const bandHeight = 64 + bandLines.length * 64;
    const bandTop = 1170 - bandHeight;
    bodyLimit = bandTop - 40;
    band.push(`<rect x="${MARGIN}" y="${bandTop}" width="${CONTENT_W}" height="${bandHeight}" fill="${PALETTE.ink}"/>`);
    bandLines.forEach((line, i) => {
      band.push(
        textEl({
          x: W / 2,
          y: bandTop + 32 + 46 + i * 64,
          size: 44,
          weight: 700,
          fill: "#FFFFFF",
          anchor: "middle",
          content: escapeXml(line),
        })
      );
    });
  }

  return [
    balanced(body, cursor + (BODY_BOTTOM - bodyLimit), { bias: 0.4 }),
    ...band,
    footerBrand(footerLabel, { y: 1262, size: 26, fill: PALETTE.muted }),
  ];
}

/**
 * Convert legacy { title, badge, bullets, highlight } slides into point slides.
 */
export function normalizeSlide(slide = {}) {
  if (slide.type === "cover" || slide.type === "cta" || slide.type === "point") return slide;
  const bullets = Array.isArray(slide.bullets) ? slide.bullets.filter(Boolean) : [];
  return {
    type: "point",
    heading: slide.title || slide.heading || "",
    figure: slide.figure || "",
    note: slide.note || [...bullets, slide.highlight].filter(Boolean).join("。"),
  };
}

/**
 * Build a 1080x1350 (4:5) SVG card. Slide types: cover (1 message only), point, cta.
 */
export function buildCardSvg({
  slide = {},
  index = 0,
  slot = "value",
  brandName = "",
  themeName = "くらしお得ラボ",
} = {}) {
  const footerLabel = String(brandName || themeName || "").slice(0, 28);
  const isAffiliate = slot === "affiliate";
  const normalized = normalizeSlide(slide);

  let parts;
  if (normalized.type === "cover") {
    parts = buildCoverSvg(normalized, { isAffiliate, footerLabel });
  } else if (normalized.type === "cta") {
    parts = buildCtaSvg(normalized, { footerLabel });
  } else {
    parts = buildPointSvg(normalized, { index, footerLabel });
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="${PALETTE.bg}"/>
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
