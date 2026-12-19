import type {
  AudienceKind,
  CampaignStatus,
  RecipientStatus,
  TemplateStatus,
} from "./types";

export type Tone = "ok" | "no" | "wait" | "info" | "warn" | "odd" | "pine" | "brass";

export const TEMPLATE_STATUS_LABEL: Record<TemplateStatus, string> = {
  draft: "مسودة",
  PENDING: "قيد المراجعة",
  APPROVED: "معتمد",
  REJECTED: "مرفوض",
  PAUSED: "موقوف مؤقتًا",
  DISABLED: "معطّل",
};
export const TEMPLATE_STATUS_TONE: Record<TemplateStatus, Tone> = {
  draft: "wait",
  PENDING: "info",
  APPROVED: "ok",
  REJECTED: "no",
  PAUSED: "warn",
  DISABLED: "no",
};

/**
 * One word per state, everywhere: pills, counters, chat, timeline, summaries.
 * (A definite failure is always "فشلت"; an unknown result is always "غير مؤكدة".)
 */
export const STATE_LABEL = {
  none: "لم تُرسل",
  queued: "في الانتظار",
  sending: "جارٍ الإرسال",
  dispatching: "جارٍ الإرسال",
  accepted: "قَبِلها واتساب",
  held: "قيد المراجعة",
  sent: "أُرسلت",
  delivered: "وصلت",
  read: "قُرئت",
  failed: "فشلت",
  blocked: "محجوبة",
  uncertain: "غير مؤكدة",
} as const;
export type DeliveryState = keyof typeof STATE_LABEL;

export const RECIPIENT_STATUS_LABEL: Record<RecipientStatus, string> = STATE_LABEL;

/** Pipeline order, then the problems. The same order drives counters and the bar. */
export const PIPELINE: RecipientStatus[] = ["queued", "sending", "accepted", "held", "sent", "delivered", "read", "failed", "blocked", "uncertain"];
/** Background class per status; counters' dots and bar segments both use it. */
export const STATUS_BG: Record<RecipientStatus, string> = {
  queued: "bg-st-queued",
  sending: "bg-st-sending",
  accepted: "bg-st-sending",
  held: "bg-st-uncertain",
  sent: "bg-st-sent",
  delivered: "bg-st-delivered",
  read: "bg-st-read",
  failed: "bg-st-failed",
  blocked: "bg-st-blocked",
  uncertain: "bg-st-uncertain",
};
export const RECIPIENT_STATUS_TONE: Record<RecipientStatus, Tone> = {
  queued: "wait",
  sending: "wait",
  accepted: "wait",
  held: "warn",
  sent: "info",
  delivered: "info",
  read: "info",
  failed: "no",
  blocked: "wait",
  uncertain: "warn",
};

export const CAMPAIGN_STATUS_LABEL: Record<CampaignStatus, string> = {
  queued: "في الطابور",
  running: "يُرسَل الآن",
  paused: "موقوف",
  done: "انتهى",
};
export const CAMPAIGN_STATUS_TONE: Record<CampaignStatus, Tone> = {
  queued: "wait",
  running: "info",
  paused: "warn",
  done: "ok",
};

export const AUDIENCE_LABEL: Record<AudienceKind, string> = {
  all: "كل جهات الاتصال",
  selected: "جهات محددة",
  test: "أرقام التجربة",
  failed: "فشل الإرسال إليهم",
};

export const TONE_CLASS: Record<Tone, string> = {
  ok: "bg-ok-soft text-ok",
  no: "bg-no-soft text-no",
  wait: "bg-wait-soft text-wait",
  info: "bg-info-soft text-info",
  warn: "bg-warn-soft text-warn",
  odd: "bg-odd-soft text-odd",
  pine: "bg-pine-soft text-pine",
  brass: "bg-brass-soft text-warn",
};
export const TONE_DOT: Record<Tone, string> = {
  ok: "bg-ok",
  no: "bg-no",
  wait: "bg-wait",
  info: "bg-info",
  warn: "bg-warn",
  odd: "bg-odd",
  pine: "bg-pine",
  brass: "bg-brass",
};

const BLOCKED_TEXT: Record<string, string> = {
  buttons_changed: "الإرسال متوقف حتى تأكيد الأزرار",
  buttons_unreadable: "تعذّرت قراءة أزرار القالب، حدّث الحالات",
  verifying: "جارٍ التحقق من القالب…",
  content_ack: "راجع النص الجديد للقالب",
};

/** Why a template cannot be used to send right now, and how loud to say it (null when it can be sent). */
export function templateBlocked(t: {
  sendBlocked?: { reason: string | null } | null;
  buttonsPending?: { reason: string } | null;
}): { text: string; tone: "no" | "warn" } | null {
  const reason =
    t.sendBlocked?.reason ??
    (t.buttonsPending ? (t.buttonsPending.reason === "unreadable" ? "buttons_unreadable" : t.buttonsPending.reason === "verify" ? "verifying" : "buttons_changed") : null);
  if (!reason) return null;
  return { text: BLOCKED_TEXT[reason] ?? "الإرسال بهذا القالب متوقف الآن", tone: reason === "verifying" ? "warn" : "no" };
}

/** Same as templateBlocked, as plain text. */
export function templateBlockedReason(t: Parameters<typeof templateBlocked>[0]): string | null {
  return templateBlocked(t)?.text ?? null;
}

export function templateTitle(t: { title?: string; name?: string }): string {
  return t.title?.trim() || t.name || "قالب";
}
