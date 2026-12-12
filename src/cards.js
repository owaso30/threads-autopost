import { existsSync, readdirSync } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { ROOT_DIR } from "./config.js";
import { getJstParts, jstDateKey } from "./time.js";

const LINUX_FONT_CANDIDATES = [
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/truetype/noto/NotoSansJP-Bold.ttf",
  "/usr/share/fonts/truetype/noto/NotoSansJP-Regular.ttf",
  "/usr/share/fonts/opentype/noto/NotoSansCJKjp-Bold.otf",
  "/usr/share/fonts/opentype/noto/NotoSansCJKjp-Regular.otf",
];

const WINDOWS_FONT_CANDIDATES = [
  "C:/Windows/Fonts/YuGothB.ttc",
  "C:/Windows/Fonts/meiryo.ttc",
  "C:/Windows/Fonts/msgothic.ttc",
];

/**
 * Resolve available Japanese font files in priority order:
 * 1) assets/fonts/, 2) Linux Noto CJK, 3) Windows system fonts.
 */
export function resolveJapaneseFontFiles() {
  const found = [];

  const localFontsDir = path.join(ROOT_DIR, "assets", "fonts");
  if (existsSync(localFontsDir)) {
    for (const entry of readdirSync(localFontsDir)) {
      if (/\.(ttf|otf|ttc)$/i.test(entry)) {
        found.push(path.join(localFontsDir, entry));
      }
    }
  }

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

/**
 * Wrap Japanese/mixed text into lines bounded by weighted column width.
 */
export function wrapJapaneseText(str = "", maxWeightedCols = 18) {
  const paragraphs = String(str || "").split(/\r?\n/);
  const lines = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;

    let current = "";
    let weight = 0;
    for (const ch of trimmed) {
      const w = charWeight(ch);
      if (weight + w > maxWeightedCols && current) {
        lines.push(current);
        current = ch;
        weight = w;
      } else {
        current += ch;
        weight += w;
      }
    }
    if (current) lines.push(current);
  }

  return lines.length > 0 ? lines : [""];
}

/**
 * Build a 1080x1350 (4:5) SVG card for Threads carousel slides.
 */
export function buildCardSvg({
  slide = {},
  index = 0,
  total = 1,
  slot = "value",
  brandName = "",
  themeName = "くらしお得ラボ",
  itemSummary = "",
} = {}) {
  const footerLabel = String(brandName || themeName || "").slice(0, 28);
  const isAffiliate = slot === "affiliate";
  const accent = isAffiliate ? "#D97706" : "#0F766E";
  const accentSoft = isAffiliate ? "#FEF3C7" : "#CCFBF1";
  const accentText = isAffiliate ? "#92400E" : "#115E59";

  const rawBadge = slide.badge || (isAffiliate ? "注目コスパ" : "保存版ポイント");
  const badgeText = isAffiliate && !/^PR/i.test(rawBadge) ? `PR | ${rawBadge}` : rawBadge;

  const titleLines = wrapJapaneseText(slide.title || "お得チェック", 15).slice(0, 3);
  const bullets = (Array.isArray(slide.bullets) ? slide.bullets : []).slice(0, 4);
  const highlightLines = wrapJapaneseText(slide.highlight || itemSummary || "", 20).slice(0, 2);

  let y = 175;
  const titleSvg = titleLines
    .map((line) => {
      const el = `<text x="72" y="${y}" font-size="56" font-weight="700" fill="#1F2937">${escapeXml(line)}</text>`;
      y += 72;
      return el;
    })
    .join("\n  ");

  const cardTop = Math.max(360, y + 20);
  let bulletY = cardTop + 88;
  const bulletsSvg = bullets
    .map((b) => {
      const wrapped = wrapJapaneseText(b, 21).slice(0, 2);
      const group = wrapped
        .map((line, lineIdx) => {
          const prefix = lineIdx === 0 ? "✓ " : "   ";
          const color = lineIdx === 0 ? "#111827" : "#374151";
          const el = `<text x="112" y="${bulletY}" font-size="36" font-weight="600" fill="${color}">${escapeXml(
            prefix + line
          )}</text>`;
          bulletY += 50;
          return el;
        })
        .join("\n    ");
      bulletY += 26;
      return group;
    })
    .join("\n  ");

  const highlightBoxY = 1010;
  const highlightSvg = highlightLines
    .map((line, idx) => {
      const hy = highlightBoxY + 68 + idx * 48;
      return `<text x="112" y="${hy}" font-size="38" font-weight="700" fill="${accentText}">${escapeXml(
        line
      )}</text>`;
    })
    .join("\n  ");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350">
  <rect width="1080" height="1350" fill="#F8F7F4"/>
  <rect x="72" y="64" width="380" height="58" rx="29" fill="${accent}"/>
  <text x="262" y="104" text-anchor="middle" font-size="28" font-weight="700" fill="#FFFFFF">${escapeXml(
    badgeText.slice(0, 18)
  )}</text>

  ${titleSvg}

  <rect x="64" y="${cardTop}" width="952" height="${highlightBoxY - cardTop - 32}" rx="28" fill="#FFFFFF" stroke="#E5E7EB" stroke-width="2"/>
  ${bulletsSvg}

  <rect x="64" y="${highlightBoxY}" width="952" height="156" rx="24" fill="${accentSoft}" stroke="${accent}" stroke-width="2"/>
  ${highlightSvg}

  <line x1="72" y1="1220" x2="1008" y2="1220" stroke="#E5E7EB" stroke-width="2"/>
  <text x="72" y="1282" font-size="26" font-weight="600" fill="#6B7280">${escapeXml(
    footerLabel
  )}</text>
  <text x="1008" y="1282" text-anchor="end" font-size="30" font-weight="700" fill="${accent}">${index + 1} / ${total}</text>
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
  itemSummary = "",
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
      total: slides.length,
      slot,
      brandName,
      themeName,
      itemSummary,
    });

    const resvg = new Resvg(svg, {
      font: {
        fontFiles,
        loadSystemFonts: true,
        defaultFontFamily: "sans-serif",
      },
      fitTo: { mode: "width", value: 1080 },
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
