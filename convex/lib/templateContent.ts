// Template reconciliation with Meta — the STRICT, simple design ("when unsure, block and ask").
//
// Meta timestamps have one-second precision, so observations are compared at whole seconds.
//
// Webhooks never change a template's content. A components webhook either is strictly older (by at
// least one full second) than the last applied observation — history only — or it BLOCKS the template
// with buttonsPending.reason "verify" (time = our server clock) and schedules a read.
//
// A read (templates.refresh / cron / scheduled re-read) parses `components` once with readComponents():
//   unreadable  -> persist block "unreadable" first (admin confirms once a later read is readable).
//   readable    -> per current block:
//     verify      read at least 1 s after the block (our clock) and body + ordered labels exactly equal
//                 ours -> clear, nothing else changes (no revision bump: campaigns need no re-acceptance).
//                 Read too early -> keep the block, re-read. Anything different -> handled like "no block".
//     unreadable  -> becomes "changed" with the read labels (admin must confirm each action).
//     changed     -> labels refreshed to the latest read.
//     no block    -> body differs: adopt Meta's body (revision +1, content acknowledgement needed);
//                    labels differ: block "changed" (revision +1). Never a positional mapping.
// Clearing "changed"/"unreadable" happens ONLY through templates.acknowledgeContentChange.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { stableHash } from "./hash";
import { buttonType, normalizeButtonPhone, restoreBody, type ButtonType, type HeaderFormat, type TemplateButton } from "./templates";

export function normalizeBody(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

export const sec = (ms: number) => Math.floor(ms / 1000);

// ---------------- parsing ----------------

export type MetaButton = Omit<TemplateButton, "action" | "type"> & { type: ButtonType };
type CardText = { text: string; button: string; url: string };
export type ReadComponents =
  | {
      ok: true;
      body: string;
      /** Every button's text, in Meta's order (a copy-code button may have none). */
      labels: string[];
      /** The same buttons with their kinds and targets (absent: all quick replies, from older callers). */
      buttons?: MetaButton[];
      header?: { format: HeaderFormat; text?: string };
      footer?: string;
      cards?: CardText[];
    }
  | { ok: false };

const HEADER_FORMATS: HeaderFormat[] = ["TEXT", "IMAGE", "VIDEO", "DOCUMENT", "LOCATION"];

/**
 * The single tolerant parser for Meta's `components`: non-array, missing/empty BODY, unknown shapes and
 * unsupported header or button types all return { ok: false }. Never throws. Pure.
 */
export function readComponents(components: unknown): ReadComponents {
  try {
    if (!Array.isArray(components)) return { ok: false };
    let body: string | undefined;
    let header: { format: HeaderFormat; text?: string } | undefined;
    let footer: string | undefined;
    const buttons: MetaButton[] = [];
    let cards: CardText[] | undefined;
    for (const c of components) {
      if (!c || typeof c !== "object") return { ok: false };
      const o = c as Record<string, unknown>;
      const type = String(o.type ?? "").toUpperCase();
      if (type === "BODY") {
        if (typeof o.text !== "string" || !o.text.trim() || body !== undefined) return { ok: false };
        body = normalizeBody(o.text);
      } else if (type === "HEADER") {
        const format = String(o.format ?? "").toUpperCase() as HeaderFormat;
        if (header || !HEADER_FORMATS.includes(format)) return { ok: false };
        if (format === "TEXT") {
          if (typeof o.text !== "string" || !o.text.trim()) return { ok: false };
          header = { format, text: o.text.trim() };
        } else header = { format };
      } else if (type === "FOOTER") {
        if (footer !== undefined || typeof o.text !== "string") return { ok: false };
        footer = o.text.trim();
      } else if (type === "CAROUSEL") {
        if (cards || !Array.isArray(o.cards) || o.cards.length < 2 || o.cards.length > 10) return { ok: false };
        cards = [];
        for (const card of o.cards) {
          const parts = card?.components;
          if (!Array.isArray(parts) || parts.length !== 3 || parts.some((p) => String(p?.type).toUpperCase() === "CAROUSEL")) return { ok: false };
          const parsed = readComponents(parts);
          if (!parsed.ok || parsed.header?.format !== "IMAGE" || parsed.buttons?.length !== 1) return { ok: false };
          const button = parsed.buttons[0];
          if (button.type !== "URL" || !button.url) return { ok: false };
          cards.push({ text: parsed.body, button: button.text, url: button.url });
        }
      } else if (type === "BUTTONS") {
        if (!Array.isArray(o.buttons)) return { ok: false };
        for (const x of o.buttons) {
          const btn = (x ?? {}) as Record<string, unknown>;
          const bt = String(btn.type ?? "").toUpperCase();
          const text = typeof btn.text === "string" ? btn.text.trim() : "";
          if (bt === "COPY_CODE") {
            const ex = Array.isArray(btn.example) ? btn.example[0] : btn.example;
            buttons.push({ type: bt, text, ...(typeof ex === "string" && ex ? { code: ex } : {}) });
            continue;
          }
          if (!text) return { ok: false };
          if (bt === "QUICK_REPLY") buttons.push({ type: bt, text });
          else if (bt === "URL" && typeof btn.url === "string") buttons.push({ type: bt, text, url: btn.url.trim() });
          else if (bt === "PHONE_NUMBER" && typeof btn.phone_number === "string") buttons.push({ type: bt, text, phone: normalizeButtonPhone(btn.phone_number) });
          else if (bt === "FLOW" && /^\d{1,32}$/.test(String(btn.flow_id)) && String(btn.flow_action ?? "navigate").toLowerCase() === "navigate") {
            buttons.push({ type: bt, text, flowId: String(btn.flow_id), flowScreen: typeof btn.navigate_screen === "string" ? btn.navigate_screen : undefined });
          } else return { ok: false };
        }
      } else {
        return { ok: false };
      }
    }
    if (body === undefined) return { ok: false };
    return { ok: true, body, labels: buttons.map((x) => x.text), buttons, header, footer, cards };
  } catch {
    return { ok: false };
  }
}

/** Do Meta's buttons match ours, kind by kind (a copy-code button's label is WhatsApp's own)? Pure. */
export function sameButtons(ours: TemplateButton[], read: Extract<ReadComponents, { ok: true }>): boolean {
  const theirs: MetaButton[] = read.buttons ?? read.labels.map((text) => ({ type: "QUICK_REPLY" as const, text }));
  if (theirs.length !== ours.length) return false;
  return theirs.every((m, i) => {
    const b = ours[i];
    const type = buttonType(b);
    if (m.type !== type) return false;
    if (type === "COPY_CODE") return true;
    if (m.text !== b.text.trim()) return false;
    if (type === "URL") return (m.url ?? "") === (b.url ?? "").trim();
    if (type === "FLOW") return m.flowId === b.flowId && (m.flowScreen ?? "FIRST_ENTRY_SCREEN") === (b.flowScreen ?? "FIRST_ENTRY_SCREEN");
    if (type === "PHONE_NUMBER") return (m.phone ?? "").replace(/\D/g, "") === (b.phone ?? "").replace(/\D/g, "");
    return true;
  });
}

// ---------------- hashes / review snapshot ----------------

type Content = Pick<Doc<"templates">, "metaCategory" | "bodyText" | "buttons" | "header" | "footer" | "cards" | "ttlSeconds">;

/** A quick reply hashes as it always did ([text, action]); other kinds add what they open or copy. */
function buttonKey(b: TemplateButton): unknown[] {
  const type = buttonType(b);
  if (type === "FLOW") return [b.text, b.action, type, b.flowId, b.flowScreen];
  return type === "QUICK_REPLY" ? [b.text, b.action] : [b.text, b.action, type, b.url ?? "", b.phone ?? "", b.code ?? ""];
}
/** Header and footer, only when present: a template with neither hashes exactly as before. */
function extrasKey(t: Omit<Content, "bodyText" | "buttons">): string {
  const extra = t.cards?.length || t.ttlSeconds ? JSON.stringify([t.ttlSeconds, t.cards?.map((c) => [c.storageId, c.text, c.url, c.button])]) : "";
  if (!t.header && !t.footer) return extra;
  const h = t.header;
  const header = h ? [h.format, h.text ?? "", h.storageId ?? "", h.location ? [h.location.latitude, h.location.longitude, h.location.name ?? "", h.location.address ?? ""] : null] : null;
  return "\u0000" + JSON.stringify([header, t.footer ?? ""]) + extra;
}

/** Hash of what a campaign reviewed: header, body, footer + ordered buttons and their actions. */
export function contentHash(t: Content): string {
  return stableHash(t.metaCategory + "\u0000" + normalizeBody(t.bodyText) + "\u0000" + JSON.stringify(t.buttons.map(buttonKey)) + extrasKey(t));
}
export function bodyHash(t: Omit<Content, "buttons">): string {
  return stableHash(t.metaCategory + "\u0000" + normalizeBody(t.bodyText) + extrasKey(t));
}
export function buttonsHash(t: Pick<Doc<"templates">, "buttons">): string {
  return stableHash(JSON.stringify(t.buttons.map(buttonKey)));
}

/** What a campaign stores when its content is reviewed (start / acceptTemplateChange). */
export function reviewSnapshot(t: Doc<"templates">) {
  return {
    templateRevision: t.contentRevision ?? 0,
    templateApprovalRevision: t.approvalRevision ?? 0,
    templateContentHash: contentHash(t),
    templateBodyHash: bodyHash(t),
    templateButtonsHash: buttonsHash(t),
    templateReviewedBody: t.bodyText,
    templateReviewedButtons: t.buttons,
  };
}

// ---------------- send blocking ----------------

/** Meta's text changed and the admin has not acknowledged it yet. */
export function contentAckPending(t: Pick<Doc<"templates">, "contentChangedAt" | "contentChangeAcknowledgedAt">): boolean {
  return t.contentChangedAt !== undefined && (t.contentChangeAcknowledgedAt ?? 0) < t.contentChangedAt;
}

export type SendBlockedReason = "buttons_changed" | "buttons_unreadable" | "verifying" | "content_ack" | null;

/** Why an (otherwise APPROVED) template cannot be sent now, or null. */
export function sendBlockedReason(t: Doc<"templates">): SendBlockedReason {
  if (t.editFrom) return "verifying";
  const p = t.buttonsPending;
  if (p?.reason === "changed") return "buttons_changed";
  if (p?.reason === "unreadable") return "buttons_unreadable";
  if (p?.reason === "verify") return "verifying";
  if (contentAckPending(t)) return "content_ack";
  return null;
}

/** May this template be sent at all right now (any kind of send)? */
export function templateSendable(t: Doc<"templates"> | null): boolean {
  return !!t && t.status === "APPROVED" && sendBlockedReason(t) === null;
}

/**
 * Must an admin accept the template's current version for this campaign? True when the campaign predates
 * stored review data, the approval status is not APPROVED or was interrupted, the content revision/hash
 * moved, or the buttons need confirming. A template merely being VERIFIED does not need acceptance.
 */
export function needsAcceptance(c: Doc<"campaigns">, t: Doc<"templates"> | null): boolean {
  if (!t) return true;
  if (c.templateContentHash === undefined || c.templateApprovalRevision === undefined) return true;
  if (t.status !== "APPROVED") return true;
  if ((t.approvalRevision ?? 0) !== c.templateApprovalRevision) return true;
  if ((t.contentRevision ?? 0) !== (c.templateRevision ?? 0)) return true;
  if (contentHash(t) !== c.templateContentHash) return true;
  const r = sendBlockedReason(t);
  return r === "buttons_changed" || r === "buttons_unreadable" || r === "content_ack";
}

/** Can this campaign send with its template right now? */
export function templateStillReviewed(c: Doc<"campaigns">, t: Doc<"templates"> | null): boolean {
  return !needsAcceptance(c, t) && templateSendable(t);
}

/** What differs from the reviewed version. */
export function changeCause(c: Doc<"campaigns">, t: Doc<"templates">): ("content" | "buttons" | "approval")[] {
  if (c.templateBodyHash === undefined || c.templateButtonsHash === undefined || c.templateApprovalRevision === undefined) {
    return ["content", "buttons", "approval"];
  }
  const cause: ("content" | "buttons" | "approval")[] = [];
  if (c.templateBodyHash !== bodyHash(t)) cause.push("content");
  const r = sendBlockedReason(t);
  if (c.templateButtonsHash !== buttonsHash(t) || r === "buttons_changed" || r === "buttons_unreadable") cause.push("buttons");
  if (c.templateApprovalRevision !== (t.approvalRevision ?? 0) || t.status !== "APPROVED") cause.push("approval");
  if (cause.length === 0 && ((t.contentRevision ?? 0) !== (c.templateRevision ?? 0) || r === "content_ack")) cause.push("content");
  return cause;
}

export const TEMPLATE_CHANGED_REASON = "تغيّر نص القالب أو حالته بعد المراجعة؛ راجع القالب ثم اقبل التغيير أو أنشئ إرسالًا جديدًا";
export const TEMPLATE_VERIFYING_REASON = "القالب قيد التحقق من واتساب؛ ستُستأنف الحملة بعد انتهاء التحقق";
export const TEMPLATE_UNCONFIRMED = "تغيّر القالب لدى واتساب ولم يؤكده المشرف بعد، أو يجري التحقق منه؛ لا يمكن الإرسال به الآن";

// ---------------- webhooks ----------------

/**
 * A components webhook: strictly older (by a full second) than the last applied observation => "history"
 * (nothing changes). Otherwise the template is BLOCKED for verification (our server clock) and the caller
 * schedules a read. A "changed"/"unreadable" block is kept as it is (it is stricter).
 */
export async function blockForVerification(ctx: MutationCtx, t: Doc<"templates">, providerAt: number): Promise<"history" | "blocked"> {
  if (t.contentObservedAt !== undefined && sec(providerAt) < sec(t.contentObservedAt)) return "history";
  const now = Date.now();
  if (!t.buttonsPending) {
    await ctx.db.patch(t._id, { buttonsPending: { labels: null, reason: "verify", at: now }, updatedAt: now });
  }
  return "blocked";
}

// ---------------- reads ----------------

export type ReadResult = "cleared" | "same" | "too_early" | "blocked_unreadable" | "body_adopted" | "buttons_changed" | "stale";

/**
 * Apply one read of Meta's components for this template. `readAt` = OUR server clock when the read
 * started. Persists an "unreadable" block before anything else. Returns what happened and whether a
 * re-read should be scheduled.
 */
export async function applyRead(
  ctx: MutationCtx,
  t: Doc<"templates">,
  readIn: ReadComponents,
  readAt: number,
): Promise<{ result: ReadResult; reread: boolean }> {
  const now = Date.now();
  let read = readIn;
  const p = t.buttonsPending ?? null;
  // A header of another kind than ours (a picture where we have none, a file where we have a place…)
  // cannot be sent from what we hold: block it like a read we cannot use.
  if (read.ok && (read.header?.format ?? null) !== (t.header?.format ?? null)) read = { ok: false };
  if (read.ok) {
    const body = restoreBody(read.body, t.bodyText);
    const cards = t.cards ?? [];
    const sameCards = cards.length === (read.cards?.length ?? 0) && (read.cards ?? []).every((c, i) =>
      cards[i].text === c.text && cards[i].button === c.button && cards[i].url === c.url);
    read = body === null || !sameCards ? { ok: false } : { ...read, body };
  }
  if (!read.ok) {
    if (p?.reason !== "unreadable") {
      await ctx.db.patch(t._id, {
        buttonsPending: { labels: null, reason: "unreadable", at: now },
        contentRevision: (t.contentRevision ?? 0) + 1,
        contentRevisionAt: now,
        updatedAt: now,
      });
      await logChange(ctx, t, "تعذّرت قراءة مكوّنات القالب من واتساب؛ الإرسال موقوف حتى يؤكده المشرف");
    }
    return { result: "blocked_unreadable", reread: false };
  }
  // A read that started before content last moved may carry older content: ignore it, read again.
  if ((t.contentRevisionAt ?? 0) > readAt) return { result: "stale", reread: true };
  if (p?.reason === "verify" && readAt < (p.at ?? 0) + 1000) return { result: "too_early", reread: true };

  const readHeaderText = read.header?.format === "TEXT" ? (read.header.text ?? "") : undefined;
  const ourHeaderText = t.header?.format === "TEXT" ? (t.header.text ?? "").trim() : undefined;
  const sameHeader = readHeaderText === ourHeaderText;
  const sameFooter = (read.footer ?? "") === (t.footer ?? "").trim();
  const sameBody = read.body === normalizeBody(t.bodyText) && sameHeader && sameFooter;
  const sameLabels = sameButtons(t.buttons, read);
  const readButtons: MetaButton[] = read.buttons ?? read.labels.map((text) => ({ type: "QUICK_REPLY" as const, text }));

  if (p?.reason === "verify" && sameBody && sameLabels) {
    // Nothing changed: lift the block, no revision bump, campaigns need no re-acceptance.
    await ctx.db.patch(t._id, { buttonsPending: null, contentObservedAt: readAt, metaBodyText: read.body });
    return { result: "cleared", reread: false };
  }

  let result: ReadResult = "same";
  let rev = t.contentRevision ?? 0;
  const patch: Partial<Doc<"templates">> = { contentObservedAt: readAt, metaBodyText: read.body };
  if (!sameBody) {
    rev++;
    Object.assign(patch, {
      bodyText: read.body,
      bodyHistory: [...(t.bodyHistory ?? []), { bodyText: t.bodyText, replacedAt: now, source: "refresh" }].slice(-20),
      contentChangedAt: now,
      contentChangeAcknowledgedAt: undefined,
    });
    if (!sameHeader && t.header) patch.header = { ...t.header, text: readHeaderText };
    if (!sameFooter) patch.footer = read.footer || undefined;
    result = "body_adopted";
    await logChange(ctx, t, "اعتُمد نص واتساب الحالي بدلاً من النص المحفوظ؛ يلزم إقرار المشرف");
  }
  const mustConfirmButtons = !sameLabels || p?.reason === "unreadable" || p?.reason === "changed";
  if (mustConfirmButtons) {
    const moved =
      JSON.stringify(p?.labels ?? null) !== JSON.stringify(read.labels) ||
      (p?.buttons !== undefined && JSON.stringify(p.buttons) !== JSON.stringify(readButtons));
    if (p?.reason !== "changed" || moved) {
      if (sameBody) rev++;
      patch.buttonsPending = { labels: read.labels, buttons: readButtons, reason: "changed", at: now };
      result = "buttons_changed";
      await logChange(ctx, t, "أزرار القالب لدى واتساب تحتاج تأكيد المشرف قبل الإرسال");
    }
  } else if (p?.reason === "verify") {
    patch.buttonsPending = null; // only the body differed: the body is now pending acknowledgement instead
  }
  if (rev !== (t.contentRevision ?? 0)) Object.assign(patch, { contentRevision: rev, contentRevisionAt: now, updatedAt: now });
  await ctx.db.patch(t._id, patch);
  return { result, reread: false };
}

async function logChange(ctx: MutationCtx, t: Doc<"templates">, text: string) {
  await ctx.db.insert("auditLog", { at: Date.now(), actorEmail: "meta", action: "template.content", detail: `${t.title ?? t.name}: ${text}` });
}

// ---------------- approval status ----------------

const RESTRICTIVENESS: Record<string, number> = { APPROVED: 0, draft: 1, PENDING: 1, PAUSED: 2, REJECTED: 3, DISABLED: 4 };
export function moreRestrictive<S extends string>(a: S, b: S): S {
  return (RESTRICTIVENESS[b] ?? 5) > (RESTRICTIVENESS[a] ?? 5) ? b : a;
}

/**
 * Apply an observed status, compared at whole seconds. Strictly older (by a full second) => ignored.
 * Same second as the last applied observation, from ANY source => keep the more restrictive status and
 * ask for one verification read. Every effective change advances approvalRevision.
 */
export async function applyTemplateStatus(
  ctx: MutationCtx,
  t: Doc<"templates">,
  next: Doc<"templates">["status"],
  observedAt: number,
  source: "webhook" | "refresh" | "submit",
  extra: Partial<Doc<"templates">> = {},
): Promise<{ applied: boolean; status: Doc<"templates">["status"]; refetch: boolean }> {
  const last = t.statusEventAt;
  let status = next;
  let refetch = false;
  if (last !== undefined && sec(observedAt) < sec(last)) return { applied: false, status: t.status, refetch: false };
  if (last !== undefined && sec(observedAt) === sec(last)) {
    status = moreRestrictive(t.status, next);
    refetch = true;
  }
  const patch: Partial<Doc<"templates">> = { ...extra, status, statusEventAt: Math.max(observedAt, last ?? 0), statusEventSource: source };
  if (status !== t.status) patch.approvalRevision = (t.approvalRevision ?? 0) + 1;
  await ctx.db.patch(t._id, patch);
  return { applied: true, status, refetch };
}
