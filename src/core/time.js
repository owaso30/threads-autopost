/**
 * @fileoverview 日本標準時（JST / UTC+9）基準の日時計算ユーティリティ。
 *
 * 責務:
 * - 実行環境（GitHub Actions の UTC 等）に依存せず、常に JST 基準で年月日・時分・曜日を算出する
 * - 投稿スロット判定・曜日矛盾チェック・セール日程判定・経過時間計算の共通基盤を提供する
 *
 * 注意点:
 * - Date 内部は UTC ミリ秒として扱い、`+9時間` シフト後に `getUTC*` メソッドで取り出すことで
 *   OS タイムゾーンやサマータイムの影響を完全に排除している。
 */

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** JST 曜日インデックス（0=日..6=土）に対応する日本語1文字表記 */
export const WEEKDAYS_JA = ["日", "月", "火", "水", "木", "金", "土"];

function toDate(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

/**
 * 指定日時の JST（UTC+9）カレンダー要素を返す。`month` は 1 始まり（1..12）。
 *
 * @param {Date|string|number} [now=new Date()] - 対象日時
 * @returns {{ year: number, month: number, day: number, hour: number, minute: number, weekday: number }}
 */
export function getJstParts(now = new Date()) {
  const jst = new Date(toDate(now).getTime() + JST_OFFSET_MS);
  return {
    year: jst.getUTCFullYear(),
    month: jst.getUTCMonth() + 1,
    day: jst.getUTCDate(),
    hour: jst.getUTCHours(),
    minute: jst.getUTCMinutes(),
    weekday: jst.getUTCDay(),
  };
}

/**
 * JST 基準の `YYYY-MM-DD` 形式の日付キーを返す。
 *
 * @param {Date|string|number} [now=new Date()] - 対象日時
 * @returns {string} 例: `"2026-12-12"`
 */
export function jstDateKey(now = new Date()) {
  const { year, month, day } = getJstParts(now);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * JST 基準の日本語1文字曜日（例: `"土"`）を返す。
 *
 * @param {Date|string|number} [now=new Date()] - 対象日時
 * @returns {string}
 */
export function weekdayJa(now = new Date()) {
  return WEEKDAYS_JA[getJstParts(now).weekday];
}

/**
 * プロンプト埋め込み用の JST 日付ラベル（例: `"2026年12月12日（土）"`）を返す。
 *
 * @param {Date|string|number} [now=new Date()] - 対象日時
 * @returns {string}
 */
export function formatJstDateLabel(now = new Date()) {
  const { year, month, day, weekday } = getJstParts(now);
  return `${year}年${month}月${day}日（${WEEKDAYS_JA[weekday]}）`;
}

/**
 * ISO 文字列または Date から JST の時（0..23）を返す。無効な日時の場合は `null`。
 *
 * @param {Date|string|number} isoOrDate - 対象日時
 * @returns {number|null}
 */
export function toJstHour(isoOrDate) {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return null;
  return getJstParts(date).hour;
}

/**
 * 2つの日時間の経過時間を時間単位（hours）で返す。
 *
 * @param {Date|string|number} from - 開始日時
 * @param {Date|string|number} to - 終了日時
 * @returns {number} 経過時間（時間）
 */
export function hoursBetween(from, to) {
  return (toDate(to).getTime() - toDate(from).getTime()) / 3600000;
}
