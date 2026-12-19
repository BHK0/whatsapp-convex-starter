import { onInbound } from "../lib/hooks";
// Applies a verified webhook payload. Called by convex/http.ts only after the
// X-Hub-Signature-256 check passed.
import { canonicalPhone, linkIdentity, setPreference } from "../lib/identity";
import { v } from "convex/values";
import { internalMutation } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { needsDisplayPhone, parseWebhook, type InboundMessage, type StatusEvent, type TemplateEvent } from "../lib/webhookParse";
import { applyDelivery } from "../lib/delivery";
import { mapMetaTemplateStatus } from "../lib/templates";
import { audit, preview, reactionPreview, readMetaPhone, restorePreview } from "../lib/store";
import { syncPhoneTicks } from "../lib/ticks";
import { applyTemplateStatus, blockForVerification } from "../lib/templateContent";

export const ingest = internalMutation({
  args: { body: v.string() },
  handler: async (ctx, { body }) => {
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      await ctx.db.insert("webhookFailures", { at: Date.now(), error: "invalid JSON", body });
      return { ok: false, reason: "bad json" };
    }
    return await applyWebhook(ctx, json);
  },
});

/** Called by http.ts in a separate transaction when ingest threw, so the body is never lost. */
export const recordFailure = internalMutation({
  args: { error: v.string(), body: v.string() },
  handler: async (ctx, { error, body }) => {
    await ctx.db.insert("webhookFailures", {
      at: Date.now(),
      error: error.slice(0, 1000),
      body,
    });
  },
});

/**
 * Re-run a stored failure through ingest (after a fix). Safe to repeat: inbound messages are
 * de-duplicated; status events may be recorded twice in the timeline.
 *   npx convex run whatsapp/webhook:reprocessFailure '{"id":"..."}'
 */
export const reprocessFailure = internalMutation({
  args: { id: v.id("webhookFailures") },
  handler: async (ctx, { id }) => {
    const f = await ctx.db.get(id);
    if (!f) throw new Error("not found");
    const result = await applyWebhook(ctx, JSON.parse(f.body));
    await ctx.db.patch(id, { reprocessedAt: Date.now() });
    return result;
  },
});

/** Suppress scheduled side effects in offline replays. */
export type ApplyOptions = { noSend?: boolean };

export async function applyWebhook(ctx: MutationCtx, json: unknown, opts: ApplyOptions = {}) {
  // Our display number is read only for the account changes that are checked against it (never for
  // the message and status webhooks that make up nearly all traffic).
  const parsed = parseWebhook(json, {
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID,
    wabaId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID,
    displayPhoneNumber: needsDisplayPhone(json) ? (await readMetaPhone(ctx))?.displayPhoneNumber : undefined,
  });
  for (const change of parsed.identities) await linkIdentity(ctx, change.phone, change.userId, change.at, change.previous);
  for (const pref of parsed.preferences) {
    await linkIdentity(ctx, pref.phone, pref.userId, pref.at);
    await setPreference(ctx, pref.phone, pref.stopped, pref.at);
  }
  for (const s of parsed.statuses) {
    await linkIdentity(ctx, s.recipient, s.recipientUserId, s.at);
    if (s.errorCode === "131050" && (s.recipient || s.recipientUserId)) await setPreference(ctx, s.recipient ?? "bsuid:" + s.recipientUserId, true, s.at);
  }
  for (const m of parsed.messages) {
    await linkIdentity(ctx, m.phone, m.userId, m.at);
    await handleInbound(ctx, { ...m, phone: await canonicalPhone(ctx, m.phone) }, opts);
  }
  for (const s of parsed.statuses) await handleStatus(ctx, s);
  for (const t of parsed.templateEvents) await handleTemplateEvent(ctx, t);
  for (const e of parsed.accountEvents) await insertAccountEvent(ctx, e);
  return {
    ok: true,
    messages: parsed.messages.length,
    statuses: parsed.statuses.length,
    templateEvents: parsed.templateEvents.length,
    accountEvents: parsed.accountEvents.length,
    ignored: parsed.ignored,
  };
}

/** Insert an account-level event once; a repeat (same key) only bumps `repeats` on the first row. */
async function insertAccountEvent(
  ctx: MutationCtx,
  e: { eventKey: string; field: string; at: number; summary: string; severity: "info" | "warning" | "critical"; handled: boolean; raw: string },
): Promise<boolean> {
  const existing = await ctx.db
    .query("accountEvents")
    .withIndex("by_eventKey", (q) => q.eq("eventKey", e.eventKey))
    .first();
  if (existing) {
    await ctx.db.patch(existing._id, { repeats: (existing.repeats ?? 0) + 1 });
    return false;
  }
  await ctx.db.insert("accountEvents", { ...e, receivedAt: Date.now() });
  return true;
}

async function handleInbound(ctx: MutationCtx, m: InboundMessage, opts: ApplyOptions) {
  const dup = await ctx.db
    .query("messages")
    .withIndex("by_waMessageId", (q) => q.eq("waMessageId", m.waMessageId))
    .first();
  if (dup) return;

  const contact = await ctx.db
    .query("contacts")
    .withIndex("by_phone", (q) => q.eq("phone", m.phone))
    .unique();
  let conv = await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", m.phone))
    .unique();
  // An emoji on an earlier message is not a new message: as in WhatsApp it adds no unread count, the
  // chat list only says who reacted to what. Taken off (empty body), the list shows the latest message again.
  const reaction = m.kind === "reaction";
  let line = preview(m.body);
  if (reaction && m.body) {
    const on = await ctx.db
      .query("messages")
      .withIndex("by_waMessageId", (q) => q.eq("waMessageId", m.contextWaMessageId))
      .first();
    line = reactionPreview("in", m.body, on?.body);
  }
  const quiet = reaction && !m.body;
  if (!conv) {
    const id = await ctx.db.insert("conversations", {
      phone: m.phone,
      contactId: contact?._id,
      profileName: m.profileName,
      lastInboundAt: m.at,
      lastMessageAt: m.at,
      lastPreview: line,
      unreadCount: reaction ? 0 : 1,
    });
    conv = (await ctx.db.get(id))!;
  } else {
    await ctx.db.patch(conv._id, {
      contactId: conv.contactId ?? contact?._id,
      profileName: m.profileName ?? conv.profileName,
      lastInboundAt: Math.max(conv.lastInboundAt ?? 0, m.at),
      lastMessageAt: quiet ? conv.lastMessageAt : Math.max(conv.lastMessageAt, m.at),
      lastPreview: !quiet && m.at >= conv.lastMessageAt ? line : conv.lastPreview,
      unreadCount: conv.unreadCount + (reaction ? 0 : 1),
    });
  }

  const messageId = await ctx.db.insert("messages", {
    conversationId: conv._id,
    contactId: contact?._id,
    phone: m.phone,
    direction: "in",
    kind: m.kind,
    body: m.body,
    contextWaMessageId: m.contextWaMessageId,
    forwarded: m.forwarded,
    buttonPayload: m.buttonPayload,
    flowAnswers: m.flow?.answers,
    media: m.media ? { ...m.media, state: m.media.waMediaId ? "pending" : "failed" } : undefined,
    location: m.location,
    contacts: m.contacts,
    waMessageId: m.waMessageId,
    status: "received",
    createdAt: m.at,
    statusAt: m.at,
  });
  // Meta keeps the file only for a while: copy it into our storage now (reading from Meta, nothing is sent).
  if (m.media?.waMediaId && !opts.noSend) await ctx.scheduler.runAfter(0, internal.whatsapp.media.fetchInbound, { messageId });
  if (quiet) await restorePreview(ctx, conv._id);
  await syncPhoneTicks(ctx, m.phone);
  await onInbound(ctx, messageId, m, opts.noSend);
}

async function handleStatus(ctx: MutationCtx, s: StatusEvent) {
  const now = Date.now();
  const msg = await ctx.db
    .query("messages")
    .withIndex("by_waMessageId", (q) => q.eq("waMessageId", s.waMessageId))
    .first();
  // A repeat of the same provider event is counted, never re-applied or appended.
  const repeat = await ctx.db
    .query("messageEvents")
    .withIndex("by_eventKey", (q) => q.eq("eventKey", s.eventKey))
    .first();
  if (repeat) {
    await ctx.db.patch(repeat._id, { repeats: (repeat.repeats ?? 0) + 1 });
    return;
  }
  const { recipient: _recipient, recipientUserId: _userId, ...eventFields } = s;
  const pendingUserId = !s.recipient ? s.recipientUserId : undefined;
  await ctx.db.insert("messageEvents", {
    ...eventFields,
    pendingUserId: msg ? undefined : pendingUserId,
    messageId: msg?._id,
    source: "webhook",
    receivedAt: now,
    matched: !!msg,
  });
  if (msg) await applyDelivery(ctx, msg, s, pendingUserId);
}

async function findTemplate(ctx: MutationCtx, e: TemplateEvent) {
  if (e.templateId) {
    const all = await ctx.db.query("templates").collect();
    const byId = all.find((t) => t.metaTemplateId === e.templateId);
    if (byId) return byId.editFrom ? null : byId;
  }
  if (e.name) {
    // A local draft that was never submitted from here is not touched by name.
    const rows = (
      await ctx.db
        .query("templates")
        .withIndex("by_name", (q) => q.eq("name", e.name!))
        .collect()
    ).filter((t) => !t.editFrom && !(t.status === "draft" && !t.metaTemplateId));
    return e.language ? rows.find((t) => t.language === e.language) ?? null : rows.length === 1 ? rows[0] : null;
  }
  return null;
}

const SEVERITY_FOR_EVENT: Record<string, "info" | "warning" | "critical"> = {
  REJECTED: "warning",
  PAUSED: "warning",
  FLAGGED: "warning",
  DISABLED: "critical",
  DELETED: "critical",
  PENDING_DELETION: "critical",
  LIMIT_EXCEEDED: "warning",
};

async function handleTemplateEvent(ctx: MutationCtx, e: TemplateEvent) {
  const now = Date.now();
  const repeat = await ctx.db
    .query("accountEvents")
    .withIndex("by_eventKey", (q) => q.eq("eventKey", e.eventKey))
    .first();
  if (repeat) {
    await ctx.db.patch(repeat._id, { repeats: (repeat.repeats ?? 0) + 1 });
    return;
  }
  const t = await findTemplate(ctx, e);
  // Each kind of template state keeps its latest provider time; an older event is history only.
  let stale = false;
  const label = e.name ?? e.templateId ?? "?";
  let summary = "";
  let severity: "info" | "warning" | "critical" = "info";

  if (e.type === "status") {
    summary = `قالب ${label}: ${e.event}${e.reason && e.reason !== "NONE" ? ` — ${e.reason}` : ""}${e.detail ? ` (${e.detail})` : ""}`;
    severity = SEVERITY_FOR_EVENT[e.event] ?? "info";
    if (t) {
      // Ordering against refreshes (older ignored; same second => more restrictive + one re-fetch);
      // every effective change advances approvalRevision.
      const status = mapMetaTemplateStatus(e.event, t.status);
      const st = await applyTemplateStatus(ctx, t, status, e.at, "webhook", {
        metaStatusRaw: e.event,
        metaTemplateId: t.metaTemplateId ?? e.templateId,
        rejectedReason: e.event === "REJECTED" ? [e.reason, e.detail].filter(Boolean).join(" — ") || undefined : status === "APPROVED" ? undefined : t.rejectedReason,
        lastSyncedAt: now,
        updatedAt: now,
      });
      if (!st.applied) stale = true;
      if (st.refetch) await ctx.scheduler.runAfter(30_000, internal.templates.refreshFromMeta, {});
    }
  } else if (e.type === "quality") {
    summary = `جودة القالب ${label}: ${e.previous ?? "?"} ← ${e.next}`;
    severity = e.next === "RED" ? "warning" : "info";
    stale = !!t && (t.qualityUpdatedAt ?? 0) > e.at;
    if (t && !stale) await ctx.db.patch(t._id, { qualityScore: e.next, qualityUpdatedAt: e.at, updatedAt: now });
  } else if (e.type === "components") {
    summary = `تعديل مكوّنات القالب ${label}`;
    if (t) {
      // Webhooks never change content. Strictly older (by a full second) than the last applied observation:
      // history only. Otherwise (newer, or the same second = ambiguous): block the template for verification
      // and read Meta's components; the read decides (and lifts the block if nothing changed).
      const r = await blockForVerification(ctx, t, e.at);
      if (r === "history") stale = true;
      else {
        await ctx.db.patch(t._id, { componentsEventAt: Math.max(t.componentsEventAt ?? 0, e.at), updatedAt: now });
        await ctx.scheduler.runAfter(5_000, internal.templates.refreshFromMeta, {});
        summary += " — القالب قيد التحقق";
        severity = "warning";
      }
    }
  } else {
    const impending = e.correct !== undefined || (e.previous === undefined && e.effectiveAt !== undefined);
    summary = impending
      ? `سيتغيّر تصنيف القالب ${label} إلى ${e.correct ?? e.next} (يغيّر السعر)`
      : `تغيّر تصنيف القالب ${label}: ${e.previous ?? "?"} ← ${e.next} (يغيّر السعر)`;
    severity = "warning";
    stale = !!t && (t.categoryEventAt ?? 0) > e.at;
    if (t && !stale) {
      const patch: Partial<Doc<"templates">> = {
        categoryEventAt: e.at,
        categoryChange: {
          kind: impending ? "impending" : "completed",
          previousCategory: e.previous,
          newCategory: impending ? (e.correct ?? e.next) : e.next,
          correctCategory: e.correct,
          effectiveAt: e.effectiveAt,
          at: e.at,
        },
        updatedAt: now,
      };
      if (!impending && (e.next === "MARKETING" || e.next === "UTILITY")) {
        if (t.metaCategory !== e.next) patch.ttlSeconds = undefined;
        patch.metaCategory = e.next;
      }
      await ctx.db.patch(t._id, patch);
      await audit(ctx, "meta-webhook", "template.category", summary);
    }
  }
  if (!t) summary += " (قالب غير معروف في التطبيق)";
  const field =
    e.type === "status"
      ? "message_template_status_update"
      : e.type === "quality"
        ? "message_template_quality_update"
        : e.type === "components"
          ? "message_template_components_update"
          : "template_category_update";
  if (stale) summary += " (حدث أقدم من الحالة الحالية؛ حُفظ في السجل فقط)";
  await ctx.db.insert("accountEvents", { eventKey: e.eventKey, at: e.at, receivedAt: now, field, summary, severity, handled: true, raw: e.raw });
}
