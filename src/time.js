const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const WEEKDAYS_JA = ["日", "月", "火", "水", "木", "金", "土"];

function toDate(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

/**
 * Return JST (UTC+9) calendar parts. Month is 1-indexed (1..12).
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
 * Return YYYY-MM-DD in JST.
 */
export function jstDateKey(now = new Date()) {
  const { year, month, day } = getJstParts(now);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Return single-character Japanese weekday in JST (e.g. "土").
 */
export function weekdayJa(now = new Date()) {
  return WEEKDAYS_JA[getJstParts(now).weekday];
}

/**
 * Return formatted JST date label (e.g. "2026年12月12日（土）").
 */
export function formatJstDateLabel(now = new Date()) {
  const { year, month, day, weekday } = getJstParts(now);
  return `${year}年${month}月${day}日（${WEEKDAYS_JA[weekday]}）`;
}

/**
 * Return JST hour (0..23) or null if invalid date.
 */
export function toJstHour(isoOrDate) {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return null;
  return getJstParts(date).hour;
}

/**
 * Return elapsed hours between two timestamps.
 */
export function hoursBetween(from, to) {
  return (toDate(to).getTime() - toDate(from).getTime()) / 3600000;
}
