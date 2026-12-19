export { normalizePhone as toIntlPhone } from "../../convex/lib/phone";
export function toLocalPhone(intl: string): string {
  return intl.startsWith("bsuid:") ? "رقم مخفي" : "+" + intl;
}

const dayFmt = new Intl.DateTimeFormat("ar-SA-u-nu-latn-ca-gregory", { day: "numeric", month: "short" });
const dayLongFmt = new Intl.DateTimeFormat("ar-SA-u-nu-latn-ca-gregory", { day: "numeric", month: "long" });

/**
 * The one clock format in the app: "3:38 م". Starts with a right-to-left mark so the
 * ص/م marker sits on the same side (after the digits, reading right to left) wherever it is placed.
 */
export function formatTime(ts: number): string {
  const d = new Date(ts);
  const h = d.getHours();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `\u200F${h12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "ص" : "م"}`;
}

/** Short stamp for lists: time today, "أمس", otherwise day + month. */
export function formatStamp(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const n = new Date(now);
  if (d.toDateString() === n.toDateString()) return formatTime(ts);
  const y = new Date(now - 86_400_000);
  if (d.toDateString() === y.toDateString()) return "أمس";
  return dayFmt.format(ts);
}

/** "2 ديسمبر، 3:38 م" */
export function formatDateTime(ts: number): string {
  return `${dayLongFmt.format(ts)}، ${formatTime(ts)}`;
}

/** "قبل ٥ دقائق" style, in plain words with western digits. */
export function formatAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "الآن";
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? "قبل دقيقة" : m === 2 ? "قبل دقيقتين" : `قبل ${m} ${m <= 10 ? "دقائق" : "دقيقة"}`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? "قبل ساعة" : h === 2 ? "قبل ساعتين" : `قبل ${h} ${h <= 10 ? "ساعات" : "ساعة"}`;
  return formatDateTime(ts);
}

export const WINDOW_MS = 24 * 60 * 60 * 1000;
export function windowOpen(lastInboundAt: number | undefined, now = Date.now()): boolean {
  return lastInboundAt !== undefined && now - lastInboundAt < WINDOW_MS;
}
/** Hours left in the 24-hour window, rounded up. */
export function windowHoursLeft(lastInboundAt: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((lastInboundAt + WINDOW_MS - now) / 3_600_000));
}

export const NAME_TOKEN = "{{1}}";
export function renderBody(body: string, name: string): string {
  return body.split(NAME_TOKEN).join(name);
}

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** "5 ديسمبر" */
export function formatDate(ts: number): string {
  return dayLongFmt.format(ts);
}
