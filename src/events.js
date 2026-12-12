import { getJstParts, jstDateKey } from "./time.js";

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
 * Resolve active Rakuten fixed events and major sales for the given JST date.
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
