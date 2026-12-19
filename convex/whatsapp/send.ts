// THE SEND LOCK. This file holds the only code in convex/ that POSTs to
// /{phone-number-id}/messages. Everything that sends (campaign worker, manual
// reply, template to one conversation, test send, auto-reply) calls
// internal.whatsapp.send.send. A vitest test fails if any other file contains
// a fetch to a /messages endpoint.
//
// Every call goes through three database steps:
//   prepare        reads test mode, runs the guard, writes the message row (queued, or blocked/failed
//                  with the reason). The duplicate rule runs once, at the gate below (the only place
//                  it decides anything: it must hold at the moment of the fetch).
//   beginDispatch  ONE atomic mutation immediately before fetch: re-reads test mode, re-runs the
//                  guard on the payload's recipient, checks the message is still queued, the campaign
//                  is running and (campaign sends) the recipient row is still this attempt's claim,
//                  re-runs the duplicate rule, then marks the message `dispatching`. Anything else:
//                  no fetch.
//   record         stores Meta's answer: accepted -> accepted/held until a webhook; definite 4xx rejection -> failed;
//                  anything unclear (network, timeout, 5xx, 2xx without id) -> uncertain.
import { syncPhoneTicks } from "../lib/ticks";
import { v } from "convex/values";
import { action, internalAction, internalQuery } from "../_generated/server";
import { grantForEmail, requireAdmin, requireInboxAccess } from "../lib/access";
import { audit } from "../lib/store";
import { userError } from "../lib/errors";
import { buildChatPayload, chatError, showChat, vChat } from "../lib/chat";
import { internalMutation } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { checkRecipient, GUARD_REASONS, normalizeTestRecipient, testRecipientSet } from "../lib/sendGuard";
import { isBusinessId, maskPhone } from "../lib/phone";
import {
  buildReactionSendPayload,
  buildTemplateSendPayload,
  buildTextSendPayload,
  buttonType,
  isMediaHeader,
  RATE_LIMIT_CODES,
  renderBody,
} from "../lib/templates";
import { adjustCampaignCounts, ensureConversation, preview, reactionPreview, recountCampaign, restorePreview, windowOpen } from "../lib/store";
import { applyDelivery } from "../lib/delivery";
import { sendEligibility, waiverFor } from "../lib/eligibility";
import { linkIdentity, lookup, restrictions, setBlock, setPreference } from "../lib/identity";
import { matchesAudience } from "../lib/audience";
import { renderPlan } from "../lib/personalization";
import { errorArabic } from "../lib/metaErrors";
import { classifySendResponse } from "../lib/sendOutcome";
import {
  contentHash,
  needsAcceptance,
  sendBlockedReason,
  TEMPLATE_CHANGED_REASON,
  TEMPLATE_UNCONFIRMED,
  TEMPLATE_VERIFYING_REASON,
  templateSendable,
  templateStillReviewed,
} from "../lib/templateContent";
import { buildMediaSendPayload, canCaption, MEDIA_TYPE_LABEL, type OutMediaType } from "../lib/media";

import { GRAPH } from "./graph";
import { autoReplyStillValid } from "../lib/hooks";
const MEDIA_MISSING = "الملف المرفق لم يعد موجوداً؛ أرفقه وأرسله من جديد";

const vContent = v.union(
  // `replyTo`: the earlier message of this conversation the text (or file) answers; WhatsApp quotes it.
  v.object({ type: v.literal("text"), text: v.string(), previewUrl: v.optional(v.boolean()), replyTo: v.optional(v.id("messages")) }),
  v.object({ type: v.literal("interactive"), chat: vChat, replyTo: v.optional(v.id("messages")) }),
  v.object({ type: v.literal("template"), templateId: v.id("templates"), greetingName: v.string() }),
  // A stored file (chat replies only). Like free text, it needs an open 24-hour window.
  v.object({
    type: v.literal("media"),
    storageId: v.id("_storage"),
    mediaType: v.union(v.literal("image"), v.literal("video"), v.literal("audio"), v.literal("document"), v.literal("voice"), v.literal("sticker")),
    mime: v.optional(v.string()),
    size: v.optional(v.number()),
    caption: v.optional(v.string()),
    filename: v.optional(v.string()),
    replyTo: v.optional(v.id("messages")),
  }),
  // An emoji on a message the contact sent (WhatsApp lets a business react only to those); "" takes it off.
  // Like free text, it needs an open 24-hour window.
  v.object({ type: v.literal("reaction"), messageId: v.id("messages"), emoji: v.string() }),
);

const vSendArgs = {
  to: v.string(),
  content: vContent,
  sentByEmail: v.string(), // the user's email, or "auto-reply"
  campaignId: v.optional(v.id("campaigns")),
  recipientId: v.optional(v.id("campaignRecipients")),
  /** The worker's claim on the recipient row (campaign sends). */
  attemptId: v.optional(v.string()),
  /** A single test send (campaigns.testSend). Campaign sends take this from the campaign row. */
  isTestSend: v.optional(v.boolean()),
  /** A manual template send the user confirmed despite a possible duplicate. */
  duplicateConfirmed: v.optional(v.boolean()),
  /** Manual sends: who asked for it and from which conversation (re-authorised at dispatch). */
  actorUserId: v.optional(v.string()),
  conversationId: v.optional(v.id("conversations")),
  /** Auto-replies: the answer that triggered it (re-checked before writing and at dispatch). */
  autoReplyFor: v.optional(v.id("messages")),
};


/** What a template message shows besides its body: header (text, file or place), footer and button kinds. */
function templateShown(t: Doc<"templates">, greetingName: string, body: string) {
  const out: Pick<Doc<"messages">, "buttonTypes" | "headerText" | "footer" | "media" | "location"> = {};
  if (t.buttons.some((b) => buttonType(b) !== "QUICK_REPLY")) out.buttonTypes = t.buttons.map(buttonType);
  if (t.footer) out.footer = t.footer;
  const h = t.header;
  if (h?.format === "TEXT" && h.text) out.headerText = renderBody(h.text, greetingName);
  if (isMediaHeader(h) && h.storageId) {
    // the body rides as the file's caption, as WhatsApp shows a template with a picture on top
    out.media = { type: h.format === "IMAGE" ? "image" : h.format === "VIDEO" ? "video" : "document", mime: h.mime, size: h.size, filename: h.filename, storageId: h.storageId, caption: body, state: "done" };
  }
  if (h?.format === "LOCATION" && h.location) out.location = h.location;
  return out;
}

export const AUTO_REPLY_OUTDATED = "لم يعد الرد التلقائي مناسبًا لهذه المحادثة";

export const NOT_ALLOWED_NOW = "لم يعد للمرسل صلاحية هذا الإرسال؛ لم تُرسل الرسالة";
export const PHONE_CHANGED = "تغيّر رقم هذه المحادثة؛ لم تُرسل الرسالة";
export const WINDOW_CLOSED_NOW = "أُغلقت نافذة الـ24 ساعة قبل الإرسال؛ أرسل قالباً معتمداً";

export const CONTACT_CHANGED = "تغيّر رقم المستلم أو حُذف بعد المعاينة";
export const REACTION_TARGET = "لا يمكن التفاعل مع هذه الرسالة";

/** The recipient row must still describe the contact: the contact exists and its phone is unchanged. */
async function contactStillMatches(ctx: MutationCtx, r: Doc<"campaignRecipients">) {
  const g = await ctx.db.get(r.contactId);
  return g && g.phone === r.phone ? g : null;
}

function acceptanceState(raw?: string) {
  return raw === "held_for_quality_assessment" || raw === "paused" ? "held" as const : "accepted" as const;
}

export const vSendResult = v.object({
  status: v.union(v.literal("accepted"), v.literal("held"), v.literal("sent"), v.literal("failed"), v.literal("blocked"), v.literal("uncertain")),
  messageId: v.optional(v.id("messages")),
  waMessageId: v.optional(v.string()),
  errorCode: v.optional(v.string()),
  errorMessage: v.optional(v.string()),
  rateLimited: v.optional(v.boolean()),
});
export type SendResult = typeof vSendResult.type;

async function addEvent(
  ctx: MutationCtx,
  messageId: Id<"messages">,
  status: string,
  source: "local" | "api",
  extra: Partial<Doc<"messageEvents">> = {},
) {
  const now = Date.now();
  await ctx.db.insert("messageEvents", { messageId, status, source, at: now, receivedAt: now, matched: true, ...extra });
}

/** Read test mode from the database. Any error => treated as ON (the guard refuses). */
async function readTestMode(ctx: MutationCtx): Promise<{ raw: unknown; error: boolean; extras: unknown }> {
  try {
    const s = await ctx.db.query("settings").first();
    return { raw: s ? s.testMode : undefined, error: false, extras: s?.extraTestRecipients }; // missing row => ON
  } catch {
    return { raw: true, error: true, extras: undefined };
  }
}

function guardFor(testMode: { raw: unknown; error: boolean; extras: unknown }, recipient: string) {
  if (testMode.error) return { allowed: false as const, reason: GUARD_REASONS.settingsError };
  return checkRecipient({ testMode: testMode.raw, recipient, testRecipient: process.env.WHATSAPP_TEST_RECIPIENT, extraTestRecipients: testMode.extras });
}

/** Is this recipient row still exactly this attempt's claim? */
function claimHolds(r: Doc<"campaignRecipients"> | null, attemptId: string | undefined, messageId?: Id<"messages">) {
  if (!r || !attemptId) return false;
  if (r.status !== "sending" || r.attemptId !== attemptId) return false;
  return messageId === undefined ? r.messageId === undefined : r.messageId === messageId;
}

type Refusal = { code: string; message: string };

/** Re-check the actor against the host's current permissions at both gates. */
async function authoriseManual(ctx: MutationCtx, actor: string): Promise<Refusal | null> {
  if (await grantForEmail(ctx, actor)) return null;
  return { code: "sender_not_allowed", message: NOT_ALLOWED_NOW };
}

/** Put a claimed row back in the queue, untouched (no attempt, no message). */
async function requeueClaim(ctx: MutationCtx, r: Doc<"campaignRecipients">) {
  await ctx.db.patch(r._id, { status: "queued", attemptId: undefined, attemptAt: undefined, messageId: undefined, updatedAt: Date.now() });
  await recountCampaign(ctx, r.campaignId);
}

/** The template changed (text revision or approval) after review: stop the campaign until an admin accepts it. */
async function pauseForTemplateChange(ctx: MutationCtx, c: Doc<"campaigns">, t: Doc<"templates"> | null) {
  // Acceptance is computed (needsAcceptance); a template that is only being verified needs none.
  const reason = needsAcceptance(c, t) ? TEMPLATE_CHANGED_REASON : TEMPLATE_VERIFYING_REASON;
  if (c.status === "running" || c.status === "queued") await ctx.db.patch(c._id, { status: "paused", pausedReason: reason });
}

export const TEST_SEND_OUTSIDE_TEST_MODE = "رسالة تجربة بعد إيقاف وضع التجربة أو تغيّر رقم التجربة؛ لم تُرسل";
export const TEMPLATE_CHANGED_SINCE_PREPARE = "تغيّر القالب بين التحضير والإرسال؛ لم تُرسل الرسالة";

/** Step 1: authorise, guard, duplicate rule, message row. Nothing is written for a refused caller. */
export const prepare = internalMutation({
  args: vSendArgs,
  handler: async (ctx, args) => {
    const now = Date.now();
    const to = args.to;
    const refusedEarly = (code: string, message: string) => ({ ok: false as const, result: { status: "blocked" as const, errorCode: code, errorMessage: message } });

    // Campaign sends: the claim must hold, the campaign must still be running, and the template must
    // still be what the campaign reviewed. Otherwise the row goes back to the queue untouched.
    let recipient: Doc<"campaignRecipients"> | null = null;
    let campaign: Doc<"campaigns"> | null = null;
    let campaignTemplate: Doc<"templates"> | null = null;
    if (args.recipientId) {
      recipient = await ctx.db.get(args.recipientId);
      campaign = args.campaignId ? await ctx.db.get(args.campaignId) : null;
      if (!claimHolds(recipient, args.attemptId) || !campaign || recipient!.campaignId !== campaign._id) {
        return refusedEarly("attempt_mismatch", errorArabic("attempt_mismatch")!);
      }
      if (campaign.status !== "running") {
        await requeueClaim(ctx, recipient!);
        return refusedEarly("campaign_paused", errorArabic("campaign_paused")!);
      }
      const tNow = await ctx.db.get(campaign.templateId);
      campaignTemplate = tNow;
      if (!templateStillReviewed(campaign, tNow)) {
        await pauseForTemplateChange(ctx, campaign, tNow);
        await requeueClaim(ctx, recipient!);
        return refusedEarly("template_changed", needsAcceptance(campaign, tNow) ? TEMPLATE_CHANGED_REASON : TEMPLATE_VERIFYING_REASON);
      }
    }

    // Manual sends: authorise BEFORE writing anything (no message row, no conversation change).
    let conversation = args.conversationId ? await ctx.db.get(args.conversationId) : null;
    if (args.conversationId && (!conversation || conversation.phone !== to)) return refusedEarly("phone_changed", PHONE_CHANGED);
    if (args.actorUserId && conversation) {
      const no = await authoriseManual(ctx, args.actorUserId);
      if (no) return refusedEarly(no.code, no.message);
    } else if (args.actorUserId) {
      return refusedEarly("sender_not_allowed", NOT_ALLOWED_NOW);
    }
    // Auto-replies: still the same answer, number and setting?
    if (args.autoReplyFor && !(await autoReplyStillValid(ctx, args.autoReplyFor, to, args.content.type === "text" ? args.content.text : ""))) {
      return refusedEarly("auto_reply_outdated", AUTO_REPLY_OUTDATED);
    }

    const testMode = await readTestMode(ctx);
    const guard = guardFor(testMode, to);
    // Test bookkeeping comes from stored state, never from the caller: the campaign row's testMode,
    // a single test send, or test mode being on right now (then only the test number is reachable).
    const isTest = campaign ? campaign.testMode : !!args.isTestSend || testMode.raw !== false;
    const contactNow = recipient ? await contactStillMatches(ctx, recipient) :
      await ctx.db.query("contacts").withIndex("by_phone", q => q.eq("phone", to)).unique();
    let personalizationHash: string | undefined;

    let body = "";
    let buttons: string[] | undefined;
    // a template's header and footer, kept on the message so the chat shows what the contact saw
    let shown: Pick<Doc<"messages">, "buttonTypes" | "headerText" | "footer" | "media" | "location"> = {};
    let templateDoc: Doc<"templates"> | null = null;
    let problem: { code: string; message: string; status: "failed" | "blocked" } | null = null;
    if (args.content.type === "text") {
      body = args.content.text;
      if (!body.trim()) problem = { code: "empty", message: "الرسالة فارغة", status: "failed" };
    } else if (args.content.type === "media") {
      const caption = canCaption(args.content.mediaType) ? (args.content.caption?.trim() ?? "") : "";
      const label = MEDIA_TYPE_LABEL[args.content.mediaType];
      body = caption ? `${label} ${caption}` : label;
    } else if (args.content.type === "interactive") {
      const invalid = chatError(args.content.chat);
      if (invalid) return refusedEarly("invalid_chat", invalid);
      const { body: summary, buttons: labels, ...card } = showChat(args.content.chat);
      body = summary;
      buttons = labels;
      shown = card;
    } else if (args.content.type === "reaction") {
      body = args.content.emoji;
    } else {
      templateDoc = campaignTemplate?._id === args.content.templateId ? campaignTemplate : await ctx.db.get(args.content.templateId);
      if (!templateDoc) {
        problem = { code: "no_template", message: "القالب غير موجود", status: "failed" };
      } else {
        const plan = renderPlan(templateDoc, args.content.greetingName, contactNow, !!args.isTestSend);
        body = plan.body;
        personalizationHash = plan.hash;
        if (plan.missing.length) problem = { code: "missing_details", message: "بيانات ناقصة: " + plan.missing.join("، "), status: "blocked" };
        buttons = templateDoc.buttons.length ? templateDoc.buttons.map((b) => b.text) : undefined;
        shown = templateShown(templateDoc, args.content.greetingName, body);
        if (templateDoc.status !== "APPROVED") {
          problem = { code: "template_not_approved", message: "القالب غير معتمد من واتساب بعد", status: "failed" };
        } else if (sendBlockedReason(templateDoc) !== null) {
          problem = { code: "template_unconfirmed", message: TEMPLATE_UNCONFIRMED, status: "blocked" };
        }
      }
    }

    conversation ??= await ensureConversation(ctx, to, { at: now, preview: preview(body) });
    // A reply quotes, and a reaction marks, one earlier message of this same conversation that WhatsApp knows.
    const targetId = args.content.type === "reaction" ? args.content.messageId : args.content.type === "template" ? undefined : args.content.replyTo;
    const targetDoc = targetId ? await ctx.db.get(targetId) : null;
    const target = targetDoc && targetDoc.conversationId === conversation._id && targetDoc.waMessageId && targetDoc.kind !== "reaction" ? targetDoc : null;
    if (args.content.type === "reaction" && (!target || target.direction !== "in")) {
      problem = { code: "reaction_target", message: REACTION_TARGET, status: "failed" };
    }
    if (!problem && args.content.type !== "template" && !windowOpen(conversation.lastInboundAt, now)) {
      problem = { code: "window_closed", message: "نافذة الـ24 ساعة مغلقة؛ أرسل قالباً معتمداً بدلاً من النص", status: "failed" };
    }
    if (!problem && recipient && !contactNow) {
      problem = { code: "contact_changed", message: CONTACT_CHANGED, status: "blocked" };
    }
    // The duplicate rule for live sends runs at the gate (beginDispatch), right before the fetch.

    const status = !guard.allowed ? "blocked" : problem ? problem.status : "queued";
    const errorCode = !guard.allowed ? "blocked" : problem?.code;
    const errorMessage = !guard.allowed ? guard.reason : problem?.message;
    const messageId = await ctx.db.insert("messages", {
      conversationId: conversation._id,
      phone: to,
      direction: "out",
      kind: args.content.type,
      chat: args.content.type === "interactive" ? args.content.chat : undefined,
      previewUrl: args.content.type === "text" ? args.content.previewUrl : undefined,
      body,
      buttons,
      // a reply to a message WhatsApp no longer knows simply goes out without the quote
      contextWaMessageId: target?.waMessageId,
      media:
        args.content.type === "media"
          ? {
              type: args.content.mediaType,
              mime: args.content.mime,
              size: args.content.size,
              filename: args.content.filename,
              caption: canCaption(args.content.mediaType) ? args.content.caption?.trim() || undefined : undefined,
              storageId: args.content.storageId,
              state: "done" as const,
            }
          : undefined,
      ...shown,
      status,
      errorCode,
      errorMessage,
      campaignId: args.campaignId,
      recipientId: args.recipientId,
      attemptId: args.attemptId,
      isTest,
      duplicateConfirmed: args.duplicateConfirmed || undefined,
      contactId: recipient?.contactId ?? contactNow?._id,
      personalizationHash,
      sampleData: args.isTestSend || undefined,
      actorUserId: args.actorUserId,
      autoReplyFor: args.autoReplyFor,
      templateId: templateDoc?._id,
      preparedContentHash: templateDoc ? contentHash(templateDoc) : undefined,
      greetingName: args.content.type === "template" ? args.content.greetingName : undefined,
      sentByEmail: args.sentByEmail,
      createdAt: now,
      statusAt: now,
    });
    if (args.content.type !== "reaction") {
      await ctx.db.patch(conversation._id, { lastMessageAt: now, lastPreview: preview(body) });
    } else if (status === "queued") {
      // the chat list says "you reacted" as WhatsApp does; taking a reaction off shows the latest message again
      if (body) await ctx.db.patch(conversation._id, { lastMessageAt: now, lastPreview: reactionPreview("out", body, target?.body) });
      else await restorePreview(ctx, conversation._id);
    }
    await addEvent(ctx, messageId, status, "local", { errorCode, errorMessage });
    // A queued message moves the ticks when it is recorded (record syncs); one refused here does now.
    if (status !== "queued") await syncPhoneTicks(ctx, to);

    if (recipient) {
      if (status === "queued") {
        // The resend approval (if any) is NOT claimed here: only an attempt that reaches `dispatching` uses it.
        await ctx.db.patch(recipient._id, { messageId, updatedAt: now });
      } else {
        await ctx.db.patch(recipient._id, {
          status: status === "blocked" ? "blocked" : "failed",
          messageId,
          errorCode,
          errorMessage,
          failedAt: now,
          updatedAt: now,
        });
        await recountCampaign(ctx, recipient.campaignId);
      }
    }
    if (status !== "queued") {
      return { ok: false as const, result: { status: status as "blocked" | "failed", messageId, errorCode, errorMessage } };
    }
    // No payload here: it is built at dispatch from the template as it is then.
    return { ok: true as const, messageId, to, cards: templateDoc?.cards?.length ? templateDoc._id : undefined };
  },
});

/** Step 2: the atomic gate immediately before fetch. */
export const beginDispatch = internalMutation({
  args: { messageId: v.id("messages"), to: v.string() },
  handler: async (
    ctx,
    { messageId, to },
  ): Promise<{ ok: true; payload: Record<string, unknown>; endpoint: "messages" | "marketing_messages"; target: string } | { ok: false; code: string; message: string }> => {
    const now = Date.now();
    const msg = await ctx.db.get(messageId);
    if (!msg || msg.direction !== "out") return { ok: false, code: "attempt_mismatch", message: "message not found" };
    if (msg.status !== "queued") return { ok: false, code: "attempt_mismatch", message: `message is ${msg.status}` };

    const recipient = msg.recipientId ? await ctx.db.get(msg.recipientId) : null;
    const campaign = msg.campaignId ? await ctx.db.get(msg.campaignId) : null;

    const refuse = async (
      code: string,
      reason: string,
      recipientTo: "blocked" | "queued" | "untouched",
    ): Promise<{ ok: false; code: string; message: string }> => {
      await ctx.db.patch(messageId, { status: "blocked", errorCode: code, errorMessage: reason, statusAt: now });
      await addEvent(ctx, messageId, "blocked", "local", { errorCode: code, errorMessage: reason });
      await syncPhoneTicks(ctx, msg.phone);
      if (recipient && recipientTo !== "untouched" && claimHolds(recipient, msg.attemptId, messageId)) {
        if (recipientTo === "queued") {
          await requeueClaim(ctx, recipient);
        } else {
          await ctx.db.patch(recipient._id, { status: "blocked", errorCode: code, errorMessage: reason, failedAt: now, updatedAt: now });
          await recountCampaign(ctx, recipient.campaignId);
        }
      }
      return { ok: false, code, message: reason };
    };

    // The payload's recipient must be the message's recipient.
    if (to !== msg.phone) return await refuse("blocked", GUARD_REASONS.badRecipient, "blocked");
    // Fresh test mode + guard.
    const guard = guardFor(await readTestMode(ctx), msg.phone);
    if (!guard.allowed) return await refuse("blocked", guard.reason, "blocked");

    // Manual sends: re-authorise the sender and the conversation from the database, now.
    const conv = await ctx.db.get(msg.conversationId);
    if (!conv || conv.phone !== msg.phone) return await refuse("phone_changed", PHONE_CHANGED, "blocked");
    if (msg.actorUserId) {
      const no = await authoriseManual(ctx, msg.actorUserId);
      if (no) return await refuse(no.code, no.message, "blocked");
    }
    // Auto-replies: still the same answer, number and setting.
    if (msg.autoReplyFor && !(await autoReplyStillValid(ctx, msg.autoReplyFor, msg.phone, msg.body))) {
      return await refuse("auto_reply_outdated", AUTO_REPLY_OUTDATED, "blocked");
    }
    // Free text only inside the 24-hour window, at this moment (manual replies and auto-replies).
    if (msg.kind !== "template" && !windowOpen(conv.lastInboundAt, now)) return await refuse("window_closed", WINDOW_CLOSED_NOW, "blocked");
    // A file is sent by a link to our stored copy: it must still be there.
    let mediaLink: string | null = null;
    if (msg.kind === "media") {
      const type = msg.media?.type;
      if (!msg.media?.storageId || !type) {
        return await refuse("media_missing", MEDIA_MISSING, "blocked");
      }
      mediaLink = await ctx.storage.getUrl(msg.media.storageId);
      if (!mediaLink) return await refuse("media_missing", MEDIA_MISSING, "blocked");
    }
    if (msg.kind === "reaction" && !msg.contextWaMessageId) return await refuse("reaction_target", REACTION_TARGET, "blocked");
    if (msg.kind === "interactive" && (!msg.chat || chatError(msg.chat))) {
      return await refuse("invalid_chat", "تعذّر التحقق من محتوى الرسالة", "blocked");
    }

    const tpl = msg.templateId ? await ctx.db.get(msg.templateId) : null;
    let contact: Doc<"contacts"> | null = null;
    if (msg.recipientId) {
      if (!claimHolds(recipient, msg.attemptId, messageId)) return await refuse("attempt_mismatch", errorArabic("attempt_mismatch")!, "untouched");
      if (!campaign || campaign.status !== "running") return await refuse("campaign_paused", errorArabic("campaign_paused")!, "queued");
      if (!templateStillReviewed(campaign, tpl)) {
        await pauseForTemplateChange(ctx, campaign, tpl);
        return await refuse("template_changed", needsAcceptance(campaign, tpl) ? TEMPLATE_CHANGED_REASON : TEMPLATE_VERIFYING_REASON, "queued");
      }
      contact = await contactStillMatches(ctx, recipient!);
      if (!contact) return await refuse("contact_changed", CONTACT_CHANGED, "blocked");
      if (campaign.expiresAt !== undefined && campaign.expiresAt <= now)
        return await refuse("expired", "انتهت مهلة إرسال الحملة", "blocked");
      if (!campaign.testMode && (contact.isTest || (campaign.audience.kind !== "failed" && !matchesAudience(contact, campaign.audience))))
        return await refuse("audience_changed", "لم يعد المستلم ضمن الفئة المختارة", "blocked");
    } else {
      contact = await ctx.db
        .query("contacts")
        .withIndex("by_phone", (q) => q.eq("phone", msg.phone))
        .unique();
    }
    // Every template send (manual, test, campaign) needs an APPROVED template at this moment.
    if (msg.kind === "template" && (!tpl || tpl.status !== "APPROVED")) {
      return await refuse("template_not_approved", "القالب غير معتمد من واتساب الآن", "blocked");
    }
    if (msg.kind === "template" && !templateSendable(tpl)) return await refuse("template_unconfirmed", TEMPLATE_UNCONFIRMED, "blocked");
    // The template must be exactly what was prepared; the payload is rebuilt from it below.
    if (msg.kind === "template" && (!msg.preparedContentHash || contentHash(tpl!) !== msg.preparedContentHash)) {
      if (msg.recipientId) {
        if (!templateStillReviewed(campaign!, tpl)) await pauseForTemplateChange(ctx, campaign!, tpl);
        return await refuse("template_changed", TEMPLATE_CHANGED_SINCE_PREPARE, "queued");
      }
      return await refuse("template_changed", TEMPLATE_CHANGED_SINCE_PREPARE, "blocked");
    }
    // Test messages (test-mode campaign, single test send, or a send made under test mode) need test mode ON
    // now and a CURRENT test number.
    if (msg.isTest) {
      const tm = await readTestMode(ctx);
      if (tm.error || tm.raw === false || !testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, tm.extras).includes(msg.phone)) {
        return await refuse("test_send_outside_test_mode", TEST_SEND_OUTSIDE_TEST_MODE, "blocked");
      }
    }
    if (msg.templateId && tpl && !msg.isTest && !(campaign?.testMode ?? false) && !msg.duplicateConfirmed) {
      const el = await sendEligibility(ctx, {
        phone: msg.phone,
        template: tpl,
        stage: "dispatch",
        excludeRecipientId: recipient?._id,
        excludeMessageId: messageId,
        waiveMessageIds: waiverFor(recipient, msg.attemptId),
      });
      if (!el.ok) return await refuse(el.code, errorArabic(el.code)!, "blocked");
    }

    const isMarketing = tpl?.metaCategory === "MARKETING";
    const restricted = await restrictions(ctx, msg.phone, isMarketing, conv);
    if (restricted) return await refuse(restricted, restricted === "marketing_stopped" ? "أوقف المستلم الرسائل التسويقية" :
      restricted === "identity_changed" ? "تغيّر معرّف المحادثة، افتح المحادثة الحالية" : "هذا المستخدم محظور", "blocked");
    const target = (await lookup(ctx, msg.phone))?.target ?? msg.phone;
    if (target !== msg.phone && (msg.isTest || !isBusinessId(target))) return await refuse("blocked", GUARD_REASONS.badRecipient, "blocked");
    const plan = tpl ? renderPlan(tpl, msg.greetingName ?? "", contact, msg.sampleData) : undefined;
    if (plan && (plan.missing.length || plan.hash !== msg.personalizationHash ||
      (recipient?.personalizationHash && recipient.personalizationHash !== plan.hash) ||
      (recipient && contact && (contact.greetingName?.trim() || contact.name) !== recipient.renderedName))) {
      return await refuse("contact_changed", "تغيّرت بيانات المستلم بعد المعاينة، أنشئ معاينة جديدة", "blocked");
    }
    if (tpl?.cards?.some(card => !card.mediaId)) return await refuse("media_missing", MEDIA_MISSING, "blocked");
    // A template's header file goes by a link to our stored copy too.
    let headerLink: string | undefined;
    if (msg.kind === "template" && isMediaHeader(tpl?.header)) {
      headerLink = tpl.header.storageId ? ((await ctx.storage.getUrl(tpl.header.storageId)) ?? undefined) : undefined;
      if (!headerLink) return await refuse("media_missing", MEDIA_MISSING, "blocked");
    }
    // Marketing consent applies on both transports. Select one before dispatch.
    const marketing = isMarketing && process.env.WHATSAPP_MARKETING_API === "enabled";
    if (isMarketing && tpl?.ttlSeconds && !marketing) {
      return await refuse("marketing_ttl", "مدة صلاحية الرسائل التسويقية تتطلب تفعيل خدمة التسويق", "blocked");
    }
    // Stamp the attempt record at dispatch (kept even if the template is deleted later).
    await ctx.db.patch(messageId, {
      status: "dispatching",
      // Dispatch-only input is no longer needed once the gate has run.
      preparedContentHash: undefined, personalizationHash: undefined,
      greetingName: undefined, sampleData: undefined,
      dispatchAt: now,
      statusAt: now,
      contactId: contact?._id ?? msg.contactId,
    });
    // A resend approval is used by the first attempt that actually reaches Meta.
    if (recipient?.resendWaiver?.length && !recipient.resendWaiverAttempt) {
      await ctx.db.patch(recipient._id, { resendWaiverAttempt: msg.attemptId });
    }
    await addEvent(ctx, messageId, "dispatching", "local");
    // No tick sync here: record (or, if the worker dies, the stale-claim sweep) settles this message and syncs.
    // Build the payload NOW, from the template as it is in this transaction (body parameter, ordered buttons
    // and their confirmed actions). Nothing prepared earlier is trusted for it.
    const payload =
      msg.kind === "template"
        ? buildTemplateSendPayload(tpl!, msg.phone, msg.greetingName ?? "", headerLink, { contact: plan?.data, flowToken: messageId })
        : msg.kind === "media"
          ? buildMediaSendPayload(
              msg.phone,
              { type: msg.media!.type as OutMediaType, link: mediaLink!, caption: msg.media!.caption, filename: msg.media!.filename },
              msg.contextWaMessageId,
            )
          : msg.kind === "reaction"
            ? buildReactionSendPayload(msg.phone, msg.contextWaMessageId!, msg.body)
            : msg.kind === "interactive"
              ? buildChatPayload(msg.phone, msg.chat!, messageId, msg.contextWaMessageId)
              : buildTextSendPayload(msg.phone, msg.body, msg.contextWaMessageId, msg.previewUrl);
    if (isBusinessId(target)) {
      delete payload.to;
      payload.recipient = target.slice(6);
    }
    // Meta performs any permitted fallback, never submit the same message twice. A
    // marketing TTL requires MM delivery and must not silently lose its deadline.
    if (marketing) payload.product_policy = tpl?.ttlSeconds ? "STRICT" : "CLOUD_API_FALLBACK";
    return { ok: true, payload, target, endpoint: marketing ? "marketing_messages" : "messages" };
  },
});

/** Step 3: store Meta's answer. */
export const record = internalMutation({
  args: {
    messageId: v.id("messages"),
    isTestSend: v.optional(v.boolean()),
    userId: v.optional(v.string()),
    outcome: v.union(v.literal("accepted"), v.literal("rejected"), v.literal("uncertain")),
    waMessageId: v.optional(v.string()),
    sendState: v.optional(v.string()),
    errorCode: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const now = Date.now();
    const msg = await ctx.db.get(a.messageId);
    if (!msg) return;
    if (a.userId) await linkIdentity(ctx, msg.phone, a.userId, now);
    if (a.errorCode === "131050") await setPreference(ctx, msg.phone, true, now);
    const pending = acceptanceState(a.sendState);
    if (a.outcome === "accepted") {
      await ctx.db.patch(a.messageId, {
        status: pending,
        waMessageId: a.waMessageId,
        sendState: a.sendState,
        errorCode: undefined,
        errorMessage: undefined,
        statusAt: now,
      });
      await addEvent(ctx, a.messageId, "api_accepted", "api", { waMessageId: a.waMessageId, sendState: a.sendState });
    } else {
      const status = a.outcome === "rejected" ? "failed" : "uncertain";
      await ctx.db.patch(a.messageId, { status, errorCode: a.errorCode, errorMessage: a.errorMessage, statusAt: now });
      await addEvent(ctx, a.messageId, a.outcome === "rejected" ? "api_error" : "api_uncertain", "api", {
        errorCode: a.errorCode,
        errorMessage: a.errorMessage,
      });
    }

    // The recipient row follows only if it is still this attempt's claim.
    const r = msg.recipientId ? await ctx.db.get(msg.recipientId) : null;
    const recipientStatusBefore = r?.status;
    // The row as this mutation leaves it (followed here, not read again).
    let row = r;
    // A resend approval covered exactly this attempt: it is used up now, whatever the outcome.
    if (r && r.resendWaiverAttempt && r.resendWaiverAttempt === msg.attemptId) {
      await ctx.db.patch(r._id, { resendWaiver: undefined, resendWaiverAttempt: undefined });
    }
    if (r && claimHolds(r, msg.attemptId, msg._id)) {
      const patch: Partial<Doc<"campaignRecipients">> =
        a.outcome === "accepted"
          ? { status: pending, waMessageId: a.waMessageId, errorCode: undefined, errorMessage: undefined, updatedAt: now }
          : a.outcome === "rejected"
            ? { status: "failed", errorCode: a.errorCode, errorMessage: a.errorMessage, failedAt: now, updatedAt: now }
            : { status: "uncertain", errorCode: a.errorCode, errorMessage: a.errorMessage, updatedAt: now };
      await ctx.db.patch(r._id, patch);
      row = { ...r, ...patch };
    }

    // The campaign's counts move with this one row (re-reading every row per send was the cost).
    if (r && recipientStatusBefore && row) {
      await adjustCampaignCounts(ctx, r.campaignId, recipientStatusBefore, row.status);
    } else if (msg.campaignId) {
      await recountCampaign(ctx, msg.campaignId);
    }

    // The recipient and its counters must reflect acceptance before replaying any early statuses.
    if (a.outcome === "accepted" && a.waMessageId) {
      const early = await ctx.db
        .query("messageEvents")
        .withIndex("by_waMessageId", q => q.eq("waMessageId", a.waMessageId))
        .collect();
      for (const event of early) {
        if (event.matched) continue;
        await ctx.db.patch(event._id, { matched: true, messageId: a.messageId, pendingUserId: undefined });
        await applyDelivery(ctx, (await ctx.db.get(a.messageId))!, event, event.pendingUserId);
      }
    }
    await syncPhoneTicks(ctx, msg.phone);
  },
});

// Operations that never send message content. The only status we can post is
// "read", on a known inbound WhatsApp message. Neither accepts a caller-supplied
// phone, WhatsApp ID or payload. Both observe the same current test-mode guard.
type ChatOperation = { messageId: string; typing: boolean } | { phone: string; block: boolean };

async function applyChatOperation(op: ChatOperation) {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!phoneNumberId || !token) throw userError("لم تُضبط بيانات الاتصال بواتساب");
  const signal = "messageId" in op;
  const endpoint = signal ? "messages" : "block_users";
  const payload = signal
    ? { status: "read", message_id: op.messageId, ...(op.typing ? { typing_indicator: { type: "text" } } : {}) }
    : { block_users: [op.phone.startsWith("bsuid:") ? { user_id: op.phone.slice(6) } : { user: "+" + op.phone }] };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${GRAPH}/${phoneNumberId}/${endpoint}`, {
      method: signal || op.block ? "POST" : "DELETE",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
      signal: controller.signal,
    });
    const json = await response.json() as {
      success?: boolean;
      block_users?: { added_users?: { input: string }[]; removed_users?: { input: string }[] };
    };
    if (!response.ok) return false;
    if (signal) return json.success === true;
    // Meta may return failed_users even on a successful HTTP response.
    const users = op.block ? json.block_users?.added_users : json.block_users?.removed_users;
    const expected = op.phone.replace(/^bsuid:/, "");
    return !!users?.some((u) => u.input?.replace(/^\+/, "") === expected);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const activityArgs = { messageId: v.id("messages"), typing: v.boolean() };
export const activityTarget = internalQuery({
  args: activityArgs,
  handler: async (ctx, { messageId, typing }) => {
    await requireInboxAccess(ctx);
    const message = await ctx.db.get(messageId);
    if (!message?.waMessageId || message.direction !== "in" || message.kind === "reaction") return null;
    const conv = await ctx.db.get(message.conversationId);
    if (!conv || conv.phone !== message.phone || await restrictions(ctx, message.phone, false, conv)) return null;
    const settings = await ctx.db.query("settings").first();
    const mode = { raw: settings?.testMode, extras: settings?.extraTestRecipients, error: false };
    if (!guardFor(mode, message.phone).allowed) return null;
    const target = (await lookup(ctx, message.phone))?.target;
    if (target && !guardFor(mode, target).allowed) return null;
    if (Date.now() - message.createdAt >= 30 * 86400_000 || (typing && !windowOpen(conv.lastInboundAt, Date.now()))) return null;
    return message.waMessageId;
  },
});

export const shareActivity = action({
  args: activityArgs,
  handler: async (ctx, args): Promise<boolean> => {
    await requireInboxAccess(ctx);
    const target = await ctx.runQuery(internal.whatsapp.send.activityTarget, args);
    if (!target) return false;
    return await applyChatOperation({ messageId: target, typing: args.typing });
  },
});

const blockArgs = { conversationId: v.id("conversations"), block: v.boolean() };
export const beginBlock = internalMutation({
  args: blockArgs,
  handler: async (ctx, { conversationId, block }) => {
    await requireAdmin(ctx);
    const c = await ctx.db.get(conversationId);
    if (!c) throw userError("المحادثة غير موجودة");
    const now = Date.now();
    if (c.blockPendingAt && c.blockPendingAt > now - 60_000) throw userError("يجري تعديل الحظر الآن");
    if (!!c.blockedAt === block) return null;
    if (block && !windowOpen(c.lastInboundAt, now)) throw userError("لا يمكن الحظر إلا خلال 24 ساعة من آخر رسالة واردة");
    const guard = guardFor(await readTestMode(ctx), c.phone);
    if (!guard.allowed) throw userError(guard.reason);
    await ctx.db.patch(c._id, { blockPendingAt: now });
    const target = (await lookup(ctx, c.phone))?.target ?? c.phone;
    if (target !== c.phone && !(guardFor(await readTestMode(ctx), target)).allowed) throw userError(GUARD_REASONS.badRecipient);
    return { phone: c.phone, at: now, target };
  },
});

export const finishBlock = internalMutation({
  args: { ...blockArgs, at: v.number(), phone: v.string(), email: v.string(), applied: v.boolean() },
  handler: async (ctx, { conversationId, block, at, phone, email, applied }) => {
    const c = await ctx.db.get(conversationId);
    if (!c || c.blockPendingAt !== at || c.phone !== phone) throw userError(PHONE_CHANGED);
    await ctx.db.patch(conversationId, { blockPendingAt: undefined, ...(applied ? { blockedAt: block ? Date.now() : undefined } : {}) });
    if (applied) await setBlock(ctx, phone, block);
    if (applied) await audit(ctx, email, block ? "conversation.block" : "conversation.unblock", maskPhone(phone));
  },
});

export const setBlocked = action({
  args: blockArgs,
  handler: async (ctx, args): Promise<void> => {
    const me = await requireAdmin(ctx);
    const claim = await ctx.runMutation(internal.whatsapp.send.beginBlock, args);
    if (!claim) return;
    let applied = false;
    try {
      applied = await applyChatOperation({ phone: claim.target, block: args.block });
    } finally {
      await ctx.runMutation(internal.whatsapp.send.finishBlock, { ...args, phone: claim.phone, at: claim.at, email: me.email, applied });
    }
    if (!applied) throw userError("لم يؤكّد واتساب تغيير الحظر؛ تحقّق من حالة جهة الاتصال في واتساب");
  },
});

/** The single sender. */
export const send = internalAction({
  args: vSendArgs,
  returns: vSendResult,
  handler: async (ctx, args): Promise<SendResult> => {
    const prepared = await ctx.runMutation(internal.whatsapp.send.prepare, args);
    if (!prepared.ok) return prepared.result;
    const { messageId, to } = prepared;

    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    // Cheap local re-check (the authoritative one is beginDispatch).
    if (!normalizeTestRecipient(process.env.WHATSAPP_TEST_RECIPIENT)) {
      const gate = await ctx.runMutation(internal.whatsapp.send.beginDispatch, { messageId, to: "" });
      return { status: "blocked", messageId, errorCode: gate.ok ? "blocked" : gate.code, errorMessage: GUARD_REASONS.noTestRecipient };
    }
    if (!phoneNumberId || !token) {
      await ctx.runMutation(internal.whatsapp.send.record, { messageId, isTestSend: args.isTestSend, outcome: "rejected", errorCode: "config", errorMessage: errorArabic("config") });
      return { status: "failed", messageId, errorCode: "config", errorMessage: errorArabic("config") };
    }

    if (prepared.cards) {
      try {
        await ctx.runAction(internal.templates.ensureCardMedia, { id: prepared.cards });
      } catch {
        await ctx.runMutation(internal.whatsapp.send.record, { messageId, outcome: "rejected", errorCode: "media_missing", errorMessage: MEDIA_MISSING });
        return { status: "failed", messageId, errorCode: "media_missing", errorMessage: MEDIA_MISSING };
      }
    }
    // The atomic gate. No fetch unless it says yes.
    const gate = await ctx.runMutation(internal.whatsapp.send.beginDispatch, { messageId, to });
    if (!gate.ok) return { status: "blocked", messageId, errorCode: gate.code, errorMessage: gate.message };
    const payload = gate.payload;
    if (isBusinessId(gate.target) ? (payload.to !== undefined || payload.recipient !== gate.target.slice(6))
      : (gate.target !== to || payload.to !== to || payload.recipient !== undefined)) {
      // Cannot happen (the gate checked the number); fail closed without calling Meta.
      await ctx.runMutation(internal.whatsapp.send.record, { messageId, isTestSend: args.isTestSend, outcome: "rejected", errorCode: "blocked", errorMessage: GUARD_REASONS.badRecipient });
      return { status: "blocked", messageId, errorCode: "blocked", errorMessage: GUARD_REASONS.badRecipient };
    }

    let outcome;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      const res = await fetch(`${GRAPH}/${phoneNumberId}/${gate.endpoint}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      // The timeout also covers reading the body: a stalled body is "uncertain", never "failed".
      let json: unknown = null;
      let bodyRead = true;
      try {
        json = JSON.parse(await res.text());
      } catch {
        bodyRead = false;
      }
      clearTimeout(timer);
      outcome = classifySendResponse({ threw: false, httpStatus: res.status, json: bodyRead ? json : null });
    } catch {
      outcome = classifySendResponse({ threw: true });
    }

    if (outcome.outcome === "accepted") {
      await ctx.runMutation(internal.whatsapp.send.record, { messageId, isTestSend: args.isTestSend, outcome: "accepted", waMessageId: outcome.waMessageId, sendState: outcome.sendState, userId: outcome.userId });
      return { status: acceptanceState(outcome.sendState), messageId, waMessageId: outcome.waMessageId };
    }
    await ctx.runMutation(internal.whatsapp.send.record, { messageId, isTestSend: args.isTestSend, outcome: outcome.outcome, errorCode: outcome.code, errorMessage: outcome.message });
    console.warn(`send: ${outcome.outcome} ${outcome.code} to ${maskPhone(to)}`);
    return {
      status: outcome.outcome === "rejected" ? "failed" : "uncertain",
      messageId,
      errorCode: outcome.code,
      errorMessage: outcome.message,
      rateLimited: outcome.outcome === "rejected" && RATE_LIMIT_CODES.has(outcome.code),
    };
  },
});
