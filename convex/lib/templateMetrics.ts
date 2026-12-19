/** Daily, per-template aggregates only. Unsupported/withheld values must never become zero. */
export type Product = "CLOUD_API" | "MARKETING_MESSAGES_LITE_API";
export type DailyMetric = {
  product: Product;
  date: number;
  sent?: number;
  delivered?: number;
  read?: number;
  spent?: number;
  clicks: { type: string; label: string; count: number }[];
};
export type Benchmarks = {
  readRate?: number;
  readBenchmark?: number;
  clickRate?: number;
  clickBenchmark?: number;
};
export type TemplateReport = {
  currency?: string;
  linkTrackingOff?: boolean;
  days: DailyMetric[];
  missing: Product[];
  benchmarks?: Benchmarks;
  previousPeriod?: Benchmarks;
};

function metric(value: unknown) {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export function benchmarks(row: Record<string, unknown>): Benchmarks {
  return {
    readRate: metric(row.marketing_messages_read_rate),
    readBenchmark: metric(row.marketing_messages_read_rate_benchmark),
    clickRate: metric(row.marketing_messages_link_btn_click_rate),
    clickBenchmark: metric(row.marketing_messages_click_rate_benchmark),
  };
}

/** Graph resets reads/clicks to zero after 7 days. Do not display these as measured zeroes. */
export function dailyMetrics(data: unknown, templateId: string, product: Product, now: number) {
  const rows: DailyMetric[] = [];
  if (!Array.isArray(data)) return rows;
  for (const set of data) {
    if (!Array.isArray(set?.data_points) || (set.product_type && String(set.product_type).toUpperCase() !== product)) continue;
    for (const point of set.data_points) {
      const seconds = metric(point?.start);
      if (!seconds || String(point.template_id) !== templateId) continue;
      const date = seconds * 1000;
      const current = date >= now - 7 * 86400000;
      const clicks: DailyMetric["clicks"] = [];
      if (current && Array.isArray(point.clicked)) {
        for (const button of point.clicked) {
          const count = metric(button?.count);
          if (count === undefined || !button.type) continue;
          clicks.push({ type: String(button.type), label: String(button.button_content ?? "").slice(0, 100), count });
        }
      }
      const cost = Array.isArray(point.cost) ? point.cost.find((c: { type?: string }) => c?.type === "amount_spent") : undefined;
      rows.push({
        product, date,
        sent: metric(point.sent),
        delivered: metric(point.delivered),
        read: current ? metric(point.read) : undefined,
        spent: metric(cost?.value),
        clicks,
      });
    }
  }
  return rows;
}

/** When peer data is unavailable, compare two complete 3-day windows.
 * Use the same template, UTC boundaries and delivery-weighted rates. An unavailable
 * product or a withheld metric must not look like a drop to zero. */
export function previousPeriod(rows: DailyMetric[], now: number): Benchmarks | undefined {
  const today = Math.floor(now / 86400000);
  const recent = rows.filter(r => {
    const age = today - Math.floor(r.date / 86400000);
    return age > 0 && age <= 6;
  });
  const products = new Set(rows.map(r => r.product));
  for (const product of products) {
    const days = recent.filter(r => r.product === product);
    if (days.length !== 6 || new Set(days.map(r => Math.floor(r.date / 86400000))).size !== 6) return;
  }
  function rate(days: DailyMetric[]) {
    let delivered = 0, read = 0;
    for (const row of days) {
      if (row.delivered === undefined || (row.delivered && row.read === undefined)) return;
      delivered += row.delivered;
      read += row.read ?? 0;
    }
    if (delivered && read <= delivered) return 100 * read / delivered;
  }
  const cutoff = (today - 3) * 86400000;
  const readRate = rate(recent.filter(r => r.date >= cutoff));
  const readBenchmark = rate(recent.filter(r => r.date < cutoff));
  if (readRate !== undefined && readBenchmark !== undefined) return { readRate, readBenchmark };
}

/** Turn Meta's current tier on the portfolio into a number for a capacity estimate. */
export function portfolioLimit(tier?: string) {
  const match = tier?.match(/^(?:TIER_)?(\d+)(K|M)?$/i);
  if (!match) return;
  return Number(match[1]) * (match[2]?.toUpperCase() === "K" ? 1000 : match[2]?.toUpperCase() === "M" ? 1000000 : 1);
}
