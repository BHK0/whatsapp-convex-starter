import { CalendarClock, Check, ChevronDown, ShieldCheck } from "lucide-react";
import { Field, Segmented } from "../components/ui";
import { cx, formatStamp } from "../lib/format";
import { AUDIENCE_LABEL } from "../lib/labels";
import type { Audience, Campaign, CampaignPreview, CampaignTiming } from "../lib/types";

// The picker and summary use the same local time zone. Convex stores UTC milliseconds.
const localTime = new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", {
  day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit",
});
const zone = localTime.resolvedOptions().timeZone;

export function campaignTitle(c: Pick<Campaign, "templateTitle" | "templateName">) {
  return c.templateTitle || c.templateName;
}

export function audienceText(a: Audience, campaigns?: Campaign[]): string {
  if (a.kind === "failed") {
    if (!a.campaignId) return "مَن فشل آخر إرسال إليهم";
    const c = campaigns?.find((x) => x._id === a.campaignId);
    return c ? 'فشل الإرسال إليهم في حملة «' + campaignTitle(c) + '» (' + formatStamp(c.createdAt) + ')' : "فشل الإرسال إليهم في حملة محددة";
  }
  return AUDIENCE_LABEL[a.kind];
}

export function CampaignCheck({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <span className="relative inline-flex size-[22px] shrink-0">
      <input type="checkbox" checked={checked} className="peer absolute inset-0 size-full cursor-pointer opacity-0"
        onChange={e => onChange(e.target.checked)} />
      <span aria-hidden className="pointer-events-none grid size-full place-items-center rounded-md border-2 border-muted bg-surface text-on-pine peer-checked:border-pine peer-checked:bg-pine peer-focus-visible:ring-2 peer-focus-visible:ring-pine peer-focus-visible:ring-offset-2">
        {checked && <Check className="size-4" strokeWidth={3} />}
      </span>
    </span>
  );
}

export function campaignState(c: Campaign, fallback: string) {
  if (c.endReason === "expired") return "انتهت المهلة";
  if (c.endReason === "cancelled") return "أُلغيت";
  return c.status === "queued" && c.scheduledAt ? "مجدولة" : fallback;
}

// null means that the option is off. An empty field must never change a scheduled send to immediate.
export type TimeInputs = { start: string | null; end: string | null };
export function parseTimes({ start, end }: TimeInputs) {
  const scheduledAt = start === null ? undefined : Date.parse(start);
  const expiresAt = end === null ? undefined : Date.parse(end);
  const now = Date.now();
  const error = scheduledAt !== undefined && !(scheduledAt > now)
    ? "اختر موعد إرسال في المستقبل."
    : expiresAt !== undefined && !(expiresAt > (scheduledAt ?? now)) ? "اختر نهاية للمهلة بعد وقت البدء." : undefined;
  return { timing: { scheduledAt, expiresAt }, error };
}

function ScheduleTime({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const timestamp = Date.parse(value);
  return (
    <div className="relative">
      <input id={id} type="datetime-local" lang="en-GB" dir="ltr" className="peer field min-w-0 tabular-nums"
        value={value} onChange={e => onChange(e.target.value)} />
      {Number.isFinite(timestamp) && (
        <span aria-hidden className="pointer-events-none absolute inset-px flex items-center justify-between rounded-xl bg-surface px-3.5 font-medium peer-focus:hidden">
          {localTime.format(timestamp)}
          <CalendarClock className="size-5 text-pine" />
        </span>
      )}
    </div>
  );
}

export function TimingPicker({ value, onChange }: {
  value: TimeInputs;
  onChange: (next: TimeInputs) => void;
}) {
  const { start, end } = value;
  const showError = start !== "" && end !== "" && parseTimes(value).error;
  return (
    <section className="mt-4 space-y-3 border-t border-line pt-4">
      <h3 className="section-title flex items-center gap-2">
        <CalendarClock className="size-5 text-pine" aria-hidden />
        موعد الإرسال
      </h3>
      <Segmented<"now" | "later">
        label="موعد الإرسال"
        value={start === null ? "now" : "later"}
        onChange={mode => onChange({ start: mode === "now" ? null : start ?? "", end })}
        options={[{ value: "now", label: "الإرسال الآن" }, { value: "later", label: "جدولة لوقت لاحق" }]}
      />
      {start !== null && (
        <Field label={"تاريخ البدء ووقته (" + zone + ")"}>
          {id => <ScheduleTime id={id} value={start} onChange={next => onChange({ start: next, end })} />}
        </Field>
      )}
      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[15px]">
        <CampaignCheck checked={end !== null} onChange={on => onChange({ start, end: on ? "" : null })} />
        إيقاف الإرسال بعد موعد محدد
      </label>
      {end !== null && (
        <Field label={"نهاية المهلة (" + zone + ")"} hint="تُلغى الرسائل التي لا تزال في الانتظار. الرسائل التي قبلها واتساب تخضع لمهلة القالب.">
          {id => <ScheduleTime id={id} value={end} onChange={next => onChange({ start, end: next })} />}
        </Field>
      )}
      {showError && <p role="alert" className="text-sm text-no">{showError}</p>}
    </section>
  );
}

export function TimingSummary({ timing }: { timing: CampaignTiming }) {
  if (!timing.scheduledAt && !timing.expiresAt) return null;
  return (
    <div className="my-2 space-y-1 text-[15px] leading-6 text-ink-2">
      {timing.scheduledAt && <p>موعد الإرسال · <bdi dir="rtl" className="text-[17px] font-semibold text-ink">{localTime.format(timing.scheduledAt)}</bdi></p>}
      {timing.expiresAt && <p>نهاية المهلة · <bdi dir="rtl" className="text-[17px] font-semibold text-ink">{localTime.format(timing.expiresAt)}</bdi></p>}
      <p className="text-base font-semibold text-ink">بتوقيت <bdi>{zone}</bdi></p>
    </div>
  );
}

export function CampaignHealth({ preview, marketing }: { preview: CampaignPreview; marketing: boolean }) {
  const h = preview.health;
  const limit = h?.estimatedRemaining ?? h?.limit;
  const over = limit !== undefined && preview.count > limit;
  const label = h?.blocked ? "واتساب يمنع الإرسال حاليًا"
    : h?.sipOnly ? "تنبيهات واتساب تخصّ مكالمات SIP فقط"
    : h?.status === "AVAILABLE" ? "الحساب جاهز للإرسال"
    : h?.status === "LIMITED" ? "الإرسال مقيّد لدى واتساب" : "تعذّر التحقق من حالة الحساب";
  return (
    <aside className="rounded-xl border border-line px-3.5 py-2.5 text-[15px] leading-6 text-ink-2">
      <h3 className={cx("flex items-center gap-2 font-medium", h?.blocked ? "text-no" : h?.status === "AVAILABLE" || h?.sipOnly ? "text-ok" : "text-warn")}>
        <ShieldCheck className="size-[18px] shrink-0" aria-hidden />{label}
      </h3>
      {h?.limit !== undefined ? (
        <details className="group">
          <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
            <span>{h.estimatedRemaining !== undefined
              ? <>المتبقي تقديريًا <strong className="num text-ink">{h.estimatedRemaining.toLocaleString("en")}</strong> من </>
              : "حدّ المحفظة خلال 24 ساعة "}
              <strong className="num text-ink">{h.limit.toLocaleString("en")}</strong>
            </span>
            <ChevronDown className="size-4 shrink-0 group-open:rotate-180" aria-hidden />
          </summary>
          <p className="text-sm text-muted">الحدّ مشترك بين أرقام المحفظة خلال 24 ساعة. نحسب المتبقي من رسائل هذا التطبيق فقط.</p>
        </details>
      ) : <p>{h?.unlimited ? "لا يوجد حدّ يومي للمحفظة." : "حدّ المحفظة غير متاح."}</p>}
      {over && <p className="text-warn">عدد المستلمين يتجاوز السعة المقدّرة. قد يتعذّر تسليم بعض الرسائل.</p>}
      {marketing && (
        <p className="mt-1">
          {h?.marketing === "ONBOARDED" ? "خدمة رسائل التسويق مفعّلة."
            : h?.marketing === "ELIGIBLE" ? "الحساب مؤهّل لرسائل التسويق. راجع شروط التفعيل في مدير واتساب."
            : h?.marketing ? <>حالة خدمة التسويق <bdi>{h.marketing}</bdi></> : "تعذّر التحقّق من تفعيل خدمة التسويق."}
        </p>
      )}
    </aside>
  );
}
