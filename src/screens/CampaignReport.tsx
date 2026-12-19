import { useState } from "react";
import { ChartNoAxesCombined, ChevronDown, RefreshCw } from "lucide-react";
import { useAction } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { Button, Panel, Segmented } from "../components/ui";
import { useRun } from "../components/toast";
import type { DailyMetric, Product, TemplateReport } from "../../convex/lib/templateMetrics";

const dateUTC = new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", { day: "numeric", month: "short", timeZone: "UTC" });
const amount = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });
const productName = (p: Product) => p === "CLOUD_API" ? "واتساب السحابي" : "رسائل التسويق";
const clicksLabel: Record<string, string> = {
  url_button: "نقرات الرابط",
  unique_url_button: "حسابات نقرت الرابط",
  quick_reply_button: "نقرات الرد السريع",
};

function Benchmarks({ report }: { report: TemplateReport }) {
  const peer = report.benchmarks;
  const hasPeer = (peer?.readRate !== undefined && peer.readBenchmark !== undefined) ||
    (peer?.clickRate !== undefined && peer.clickBenchmark !== undefined);
  const b = hasPeer ? peer : report.previousPeriod;
  const comparisons = [
    { label: "القراءة", actual: b?.readRate, target: b?.readBenchmark, tip: "ابدأ بهدف الرسالة، واختبر وقت إرسال آخر." },
    { label: "نقر الرابط", actual: b?.clickRate, target: b?.clickBenchmark, tip: "سمِّ زر الرابط بما سيفتحه، مثل «عرض التفاصيل»." },
  ].filter(item => item.actual !== undefined && item.target !== undefined);
  return (
    <div className="mt-4 space-y-2 border-t border-line pt-3 text-sm leading-6">
      <h3 className="font-semibold">{hasPeer ? "مقارنة رسائل التسويق بآخر 30 يومًا" : "مقارنة أداء القالب"}</h3>
      {comparisons.length === 0 ? <p className="text-muted">لا توجد بيانات كافية للمقارنة. تتطلب مقارنة المنشآت صلاحية قراءة إحصاءات الإعلان.</p> : (
        <>
          <p className="text-muted">{hasPeer ? "يعرض واتساب أداء القالب مقارنة بقوالب مماثلة لدى منشآت أخرى." : "آخر 3 أيام مكتملة مقابل الأيام الثلاثة السابقة لنفس القالب. لم تتوفر مقارنة المنشآت من واتساب."}</p>
          {comparisons.map(({ label, actual, target, tip }) => (
            <div key={label}>
              <p>{label} <strong className="num">{actual!.toFixed(1)}%</strong> مقابل <span className="num">{target!.toFixed(1)}%</span></p>
              {actual! < target! && <p className="text-pine-ink">اقتراح · {tip}</p>}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function Money({ value, currency }: { value: number; currency?: string }) {
  return (
    <bdi dir="ltr" className="inline-flex items-baseline gap-1.5 tabular-nums">
      {amount.format(value)}<span className="text-sm font-medium">{currency === "SAR" ? "ر.س" : currency ?? "بعملة الحساب"}</span>
    </bdi>
  );
}

function Metrics({ report, days }: { report: TemplateReport; days: string }) {
  const { days: rows, currency } = report;
  const cost = rows.filter(r => r.spent !== undefined);
  const reportedDays = new Set(rows.map(r => r.date));
  const partial = report.missing.length > 0 || reportedDays.size < Number(days);
  return (
    <>
      <div className="mt-3 rounded-xl bg-sunk px-3.5 py-3">
        <p className="text-[15px] font-medium text-ink-2">إجمالي البيانات المتاحة خلال {days === "7" ? "7 أيام" : days + " يومًا"} · كل الحملات</p>
        <div className="my-3 flex flex-wrap items-center justify-between gap-2 border-b border-line-strong pb-3">
          <span>{!partial && cost.length === rows.length ? "الإنفاق" : "الإنفاق المتاح"}</span>
          <strong className="text-xl">{cost.length ? <Money currency={currency} value={cost.reduce((total, row) => total + row.spent!, 0)} /> : "—"}</strong>
        </div>
        <dl className="flex divide-x divide-line-strong text-center">
          {(["sent", "delivered", "read"] as const).map(key => key === "read" && days !== "7" ? null : (
            <div key={key} className="flex-1">
              <dt className="text-base text-ink-2">{{ sent: "أُرسلت", delivered: "وصلت", read: "قُرئت" }[key]}</dt>
              <dd className="text-xl font-semibold">{rows.every(r => r[key] !== undefined) ? rows.reduce((sum, r) => sum + r[key]!, 0) : "—"}</dd>
            </div>
          ))}
        </dl>
      </div>
      {days !== "7" && <p className="mt-3 text-sm text-ink-2">القراءات والنقرات لآخر 7 أيام فقط. تعني علامة «—» أن الرقم غير متاح.</p>}
      <details className="group mt-2">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between text-[15px] font-semibold text-pine-ink [&::-webkit-details-marker]:hidden">
          التفاصيل اليومية ونقرات الأزرار <ChevronDown className="size-5 group-open:rotate-180" aria-hidden />
        </summary>
        <ul className="mt-1 max-h-80 divide-y divide-line-strong overflow-y-auto rounded-xl border border-line-strong px-3.5 text-[15px] leading-6" aria-label="نتائج كل يوم بالتوقيت العالمي">
          {rows.map((day, i) => (
            <li key={i} className="space-y-3 py-3 tabular-nums">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 font-medium">
                <span className="w-full text-base font-semibold">يوم <bdi dir="rtl">{dateUTC.format(day.date)}</bdi> · كل الحملات</span>
                <span className="text-sm text-muted">{productName(day.product)}</span>
                {rows.length > 1 && (day.spent === undefined ? "التكلفة غير متاحة" : <Money value={day.spent} currency={currency} />)}
              </div>
              <dl className="grid grid-cols-3 divide-x divide-line text-center">
                {([["أُرسلت", day.sent], ["وصلت", day.delivered], ["قُرئت", day.read]] as const).map(([label, count]) => (
                  <div key={label}>
                    <dt className="text-base font-medium text-ink-2">{label}</dt>
                    <dd className="text-xl font-semibold">{count ?? "—"}</dd>
                  </div>
                ))}
              </dl>
              {day.clicks.map(({ label, type, count }, index) => (
                <p key={index} className="flex items-center justify-between gap-3 border-t border-line pt-2">
                  <span className="min-w-0 break-words text-ink-2">{clicksLabel[type] ?? type} {label && <>«<bdi>{label}</bdi>»</>}</span>
                  <strong className="text-lg">{count}</strong>
                </p>
              ))}
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

/** Fetched on demand. The WABA reports template totals across all campaigns and senders. */
export function CampaignReport({ title, templateId, marketing }: { title: string; templateId: string; marketing: boolean }) {
  const loadReport = useAction(api.whatsapp.graph.templateReport);
  const { busy, run } = useRun();
  const [days, setDays] = useState<"7" | "30" | "90">("7");
  const [report, setReport] = useState<TemplateReport | null>(null);
  const load = (period: typeof days) => {
    setDays(period);
    setReport(null);
    void run("metrics", () => loadReport({ templateId: templateId as Id<"templates">, days: Number(period) as 7 | 30 | 90 })).then(setReport).catch(() => {});
  };
  return (
    <Panel className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title">الإنفاق والنقرات</h2>
        <Button variant="secondary" size="sm" busy={!!busy} onClick={() => load(days)}
          icon={report ? <RefreshCw className="size-4" /> : <ChartNoAxesCombined className="size-4" />}>
          {report ? "تحديث" : "عرض الإحصاءات"}
        </Button>
      </div>
      <p className="hint">قالب «<bdi>{title}</bdi>» · كل الحملات بالتوقيت العالمي</p>
      {report && (
        <div className="mt-3">
          <Segmented label="الفترة" value={days} onChange={load}
            options={[{ value: "7", label: "7 أيام" }, { value: "30", label: "30 يومًا" }, { value: "90", label: "90 يومًا" }]} />
          {report.linkTrackingOff && <p className="mt-2 text-sm text-warn">تتبّع الروابط غير مفعّل لهذا القالب.</p>}
          {!!report.missing.length && <p className="mt-2 text-sm leading-6 text-warn">
            تعذّر جلب بيانات {report.missing.map(productName).join(" و")}. راجع صلاحيات الإحصاءات في مدير واتساب.
          </p>}
          {report.days.length ? <Metrics days={days} report={report} /> : (
            <p className="mt-3 text-sm text-muted">لا توجد نتائج متاحة لهذه الفترة.</p>
          )}
          {marketing && <Benchmarks report={report} />}
        </div>
      )}
    </Panel>
  );
}
