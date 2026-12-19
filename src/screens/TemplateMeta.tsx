import { AlertTriangle, Loader2, OctagonAlert } from "lucide-react";
import { Badge } from "../components/ui";
import { cx, formatAgo, formatDate } from "../lib/format";
import { TEMPLATE_STATUS_LABEL, TEMPLATE_STATUS_TONE, templateBlocked, type Tone } from "../lib/labels";
import type { Template } from "../lib/types";

export const META_CATEGORY_LABEL: Record<string, string> = {
  UTILITY: "خدمي",
  MARKETING: "تسويقي",
  AUTHENTICATION: "مصادقة",
};
const catLabel = (c: string) => META_CATEGORY_LABEL[c] ?? c;

export const QUALITY: Record<string, { label: string; tone: Tone }> = {
  GREEN: { label: "جودة عالية", tone: "ok" },
  YELLOW: { label: "جودة متوسطة", tone: "warn" },
  RED: { label: "جودة منخفضة", tone: "no" },
};

const META_RAW: Record<string, string> = {
  FLAGGED: "عليه ملاحظة جودة",
  IN_APPEAL: "قيد الاعتراض",
  LOCKED: "مقفل",
  PENDING_DELETION: "قيد الحذف",
  LIMIT_EXCEEDED: "تجاوز الحد",
};

const REJECT_REASON: Record<string, string> = {
  INVALID_FORMAT: "صيغة النص لا تطابق شروط واتساب",
  TAG_CONTENT_MISMATCH: "النص لا يناسب الفئة المختارة",
  INCORRECT_CATEGORY: "الفئة المختارة غير مناسبة للنص",
  PROMOTIONAL: "عُدّ النص ترويجيًا",
  ABUSIVE_CONTENT: "النص مخالف لسياسات واتساب",
  SCAM: "اشتُبه بأن النص احتيالي",
  NONE: "لم تذكر واتساب سببًا",
};
export function rejectReasonArabic(raw: string): string {
  const key = Object.keys(REJECT_REASON).find((k) => raw.toUpperCase().startsWith(k));
  if (key) return REJECT_REASON[key];
  return /[؀-ۿ]/.test(raw) ? raw : "رفضته واتساب. راجع التفاصيل التقنية.";
}

/** What WhatsApp bills today: the effective category, else the completed change, else the requested one. */
export function effectiveCategory(t: Template): string {
  if (t.effectiveCategory) return t.effectiveCategory;
  if (t.categoryChange && !t.categoryChange.pending) return t.categoryChange.to;
  if (t.categoryChange?.pending && t.categoryChange.from) return t.categoryChange.from;
  return t.metaCategory;
}

export function TemplateMeta({ t }: { t: Template }) {
  const q = t.quality ? QUALITY[t.quality] : undefined;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge tone={TEMPLATE_STATUS_TONE[t.status]} dot>
        {TEMPLATE_STATUS_LABEL[t.status]}
      </Badge>
      <Badge tone="pine">{catLabel(effectiveCategory(t))}</Badge>
      <Badge tone="wait">{t.language === "ar" ? "عربي" : t.language}</Badge>
      {q && t.status !== "draft" && <Badge tone={q.tone}>{q.label}</Badge>}
      {t.metaStatusRaw && META_RAW[t.metaStatusRaw] && <Badge tone="warn">{META_RAW[t.metaStatusRaw]}</Badge>}
    </div>
  );
}

/** An approved template that cannot be sent right now says so, plainly, above everything else. */
export function BlockedLine({ t, className }: { t: Template; className?: string }) {
  const b = templateBlocked(t);
  if (!b) return null;
  return (
    <p
      className={cx(
        "flex items-start gap-1.5 text-[14px] leading-5 font-semibold",
        b.tone === "no" ? "text-no" : "text-warn",
        className,
      )}
    >
      {b.tone === "no" ? <OctagonAlert className="mt-px size-4 shrink-0" aria-hidden /> : <Loader2 className="mt-px size-4 shrink-0 animate-spin" aria-hidden />}
      {b.text}
    </p>
  );
}

export function CategoryChangeNote({ t }: { t: Template }) {
  const cc = t.categoryChange;
  if (!cc) return null;
  const text = cc.pending
    ? `ستتغير فئته إلى ${catLabel(cc.to)}${cc.effectiveAt ? ` في ${formatDate(cc.effectiveAt)}` : " قريبًا"}، ويتغيّر معها سعر الرسالة.`
    : `غيّرتها واتساب${cc.from ? ` من ${catLabel(cc.from)}` : ""} إلى ${catLabel(cc.to)}${cc.at ? ` (${formatAgo(cc.at)})` : ""}، ويتغيّر بذلك سعر الرسالة.`;
  return (
    <p className="flex items-start gap-2 rounded-lg bg-warn-soft px-3 py-2 text-[13px] leading-5 text-warn">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{text}</span>
    </p>
  );
}
