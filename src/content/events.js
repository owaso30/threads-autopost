/**
 * @fileoverview 楽天市場の固定イベント日・大型セール期間および月次季節キーワードを解決するモジュール。
 *
 * 責務:
 * - `config/sale_calendar.json` と JST 日付を突き合わせ、当日のイベント状態（`isEventDay` / `isMajorSale`）を判定する
 * - イベントに応じた推奨切り口（`recommendedAngles`）と月別季節キーワード（`monthSeasonKeywords`）を返す
 *
 * 注意点:
 * - セール開始・終了日の判定はすべて JST（`YYYY-MM-DD`）で行う。
 */

import { getJstParts, jstDateKey } from "../core/time.js";

/** 月別（1〜12月）の季節ニーズ・節電・防災キーワード */
const SEASON_KEYWORDS = new Map([
  [12, ["防寒", "乾燥対策", "節電", "年末ストック"]],
  [1, ["防寒", "乾燥対策", "節電", "冬支度"]],
  [2, ["防寒", "乾燥対策", "花粉準備", "節電"]],
  [3, ["新生活", "花粉対策", "収納見直し", "春支度"]],
  [4, ["新生活", "花粉対策", "収納見直し", "お弁当・時短"]],
  [5, ["梅雨準備", "除湿", "衣替え", "UV対策"]],
  [6, ["梅雨対策", "除湿", "カビ・湿気対策", "部屋干し"]],
  [7, ["暑さ対策", "節電", "熱中症対策", "冷感グッズ"]],
  [8, ["暑さ対策", "節電", "夏休みストック", "冷感グッズ"]],
  [9, ["防災見直し", "秋支度", "衣替え", "台風備蓄"]],
  [10, ["乾燥対策", "秋支度", "暖房準備", "節電"]],
  [11, ["防寒", "乾燥対策", "大掃除準備", "節電"]],
]);

/**
 * 指定日時（JST）に該当する楽天固定イベント（1日・5と0の日・18日）および大型セールを解決する。
 *
 * @param {Date|string|number} [now=new Date()] - 判定対象日時
 * @param {Object} [calendar={}] - `config/sale_calendar.json` の内容
 * @returns {{
 *   dateKey: string,
 *   isEventDay: boolean,
 *   isMajorSale: boolean,
 *   activeFixed: Array<Object>,
 *   activeSales: Array<Object>,
 *   eventSummary: string,
 *   recommendedAngles: Array<string>,
 *   monthSeasonKeywords: Array<string>
 * }}
 */
export function getActiveRakutenEvents(now = new Date(), calendar = {}) {
  const { month, day } = getJstParts(now);
  const dateKey = jstDateKey(now);

  const fixedRules = Array.isArray(calendar?.fixedRules) ? calendar.fixedRules : [];
  const majorSales = Array.isArray(calendar?.majorSales) ? calendar.majorSales : [];

  const activeFixed = fixedRules.filter(
    (rule) => Array.isArray(rule.days) && rule.days.includes(day)
  );
  const activeSales = majorSales.filter(
    (sale) => sale.startDate && sale.endDate && dateKey >= sale.startDate && dateKey <= sale.endDate
  );

  const isEventDay = activeFixed.length > 0 || activeSales.length > 0;
  const isMajorSale = activeSales.length > 0;

  const summaryParts = [
    ...activeSales.map((s) => `${s.name}（${s.boost}）`),
    ...activeFixed.map((r) => `${r.name}（${r.boost}）`),
  ];

  const angleSet = new Set();
  for (const rule of activeFixed) {
    for (const angle of rule.recommendedAngles || []) {
      angleSet.add(angle);
    }
  }
  if (isMajorSale) {
    angleSet.add("event_rush");
    angleSet.add("deal_math");
  }
  if (angleSet.size === 0) {
    angleSet.add("deal_math");
    angleSet.add("failure_avoid");
    angleSet.add("qol_upgrade");
  }

  return {
    dateKey,
    isEventDay,
    isMajorSale,
    activeFixed,
    activeSales,
    eventSummary: summaryParts.length > 0 ? summaryParts.join(" / ") : "通常日（イベント外）",
    recommendedAngles: [...angleSet],
    monthSeasonKeywords: SEASON_KEYWORDS.get(month) || ["日用品", "時短家事"],
  };
}
