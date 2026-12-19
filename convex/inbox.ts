// Queries and actions for the shared WhatsApp inbox.
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { action, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAdmin, requireInboxAccess, requireStaff } from "./lib/access";
import { userError } from "./lib/errors";
import { audit, contactByPhone, windowOpen } from "./lib/store";
import { isSingleEmoji } from "./lib/templates";
import { maskPhone } from "./lib/phone";
import { messageCountsAs, sendEligibility } from "./lib/eligibility";
import { errorArabic } from "./lib/metaErrors";
import type { SendResult } from "./whatsapp/send";
import { ConvexError } from "convex/values";
import { isTestModeOn, testRecipientSet } from "./lib/sendGuard";
import { TEMPLATE_UNCONFIRMED } from "./lib/templateContent";
import { canCaption, classifyUpload, MAX_CAPTION, specialMediaError } from "./lib/media";
import { chatError, vChat } from "./lib/chat";
import { conversationTick } from "./lib/ticks";

export const NOT_FOUND = "المحادثة غير موجودة";
export const DUPLICATE_TEMPLATE = "أُرسل هذا القالب لهذا الرقم من قبل أو ربما أُرسل. أكّد إن أردت الإرسال مرة أخرى.";
export const NEUTRAL_GREETING = "عميلنا الكريم";

async function testNumbers(ctx: QueryCtx) {
  const settings = await ctx.db.query("settings").first();
  return testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, settings?.extraTestRecipients);
}

async function describeChat(ctx: QueryCtx, c: Doc<"conversations">, numbers: string[]) {
  const [contact, tick] = await Promise.all([contactByPhone(ctx, c.phone), conversationTick(ctx, c)]);
  return {
    _id: c._id,
    phone: c.phone,
    contactId: contact?._id,
    contactName: contact?.name,
    contactGreetingName: contact?.greetingName,
    contactIsTest: contact?.isTest ?? false,
    isTestNumber: numbers.includes(c.phone),
    profileName: c.profileName,
    blockedAt: c.blockedAt,
    lastInboundAt: c.lastInboundAt,
    lastMessageAt: c.lastMessageAt,
    lastPreview: c.lastPreview,
    unreadCount: c.unreadCount,
    lastDirection: tick.direction,
    lastStatus: tick.status,
    windowOpen: windowOpen(c.lastInboundAt, Date.now()),
  };
}

export const conversations = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    await requireInboxAccess(ctx);
    const rows = await ctx.db.query("conversations").withIndex("by_lastMessageAt").order("desc").paginate(paginationOpts);
    const numbers = await testNumbers(ctx);
    return { ...rows, page: await Promise.all(rows.page.map((c) => describeChat(ctx, c, numbers))) };
  },
});

export const overview = query({
  args: {},
  handler: async (ctx) => {
    const { email, role } = await requireInboxAccess(ctx);
    const settings = await ctx.db.query("settings").first();
    return { email, isAdmin: role === "admin", testMode: isTestModeOn(settings?.testMode) };
  },
});

/** Number of chats with unread messages, for a host navigation badge. */
export const unread = query({
  args: {},
  handler: async (ctx) => {
    await requireInboxAccess(ctx);
    const rows = await ctx.db.query("conversations").withIndex("by_unread", (q) => q.gt("unreadCount", 0)).collect();
    return rows.length;
  },
});

export const conversation = query({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    await requireInboxAccess(ctx);
    const c = await ctx.db.get(conversationId);
    return c ? await describeChat(ctx, c, await testNumbers(ctx)) : null;
  },
});

/** Only the contact belonging to the selected conversation, for template previews. */
export const templateContext = query({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    await requireStaff(ctx);
    const c = await ctx.db.get(conversationId);
    return c ? await contactByPhone(ctx, c.phone) : null;
  },
});

/** The last `limit` messages (default 100, max 300), oldest first. */
export const messages = query({
  args: { conversationId: v.id("conversations"), limit: v.optional(v.number()) },
  handler: async (ctx, { conversationId, limit }) => {
    await requireInboxAccess(ctx);
    if (!(await ctx.db.get(conversationId))) return [];
    const n = Math.min(Math.max(Math.floor(limit ?? 100), 1), 300);
    const all = await ctx.db
      .query("messages")
      .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
      .order("desc")
      .take(n);
    // Emoji reactions are rows of their own (newest first here). Each message shows the latest one from the
    // contact and the latest of ours that went out; an empty emoji means it was taken off.
    const rows = all.filter((m) => m.kind !== "reaction");
    const reactions = new Map<string, { theirs?: string; ours?: string }>();
    for (const r of all) {
      if (r.kind !== "reaction" || !r.contextWaMessageId) continue;
      if (r.direction === "out" && (r.status === "failed" || r.status === "blocked")) continue;
      const on = reactions.get(r.contextWaMessageId) ?? {};
      const who = r.direction === "in" ? "theirs" : "ours";
      if (on[who] === undefined) on[who] = r.body;
      reactions.set(r.contextWaMessageId, on);
    }
    const urls = new Map<string, string | null>();
    for (const m of rows) {
      if (m.media?.storageId && m.media.state === "done") urls.set(m._id, await ctx.storage.getUrl(m.media.storageId));
    }
    // The message a reply quotes (or a pressed button belongs to): among these rows, else looked up, and
    // only ever from this same conversation.
    const byWaId = new Map(rows.filter((m) => m.waMessageId).map((m) => [m.waMessageId!, m]));
    const quotedOf = async (m: Doc<"messages">) => {
      if (!m.contextWaMessageId) return undefined;
      let q: Doc<"messages"> | null | undefined = byWaId.get(m.contextWaMessageId);
      if (!q) {
        q = await ctx.db
          .query("messages")
          .withIndex("by_waMessageId", (x) => x.eq("waMessageId", m.contextWaMessageId))
          .first();
        if (q && (q.conversationId !== conversationId || q.kind === "reaction")) q = null;
      }
      if (!q) return undefined;
      const picture = q.media?.storageId && q.media.state === "done" && (q.media.type === "image" || q.media.type === "sticker");
      const thumbUrl = picture ? (urls.has(q._id) ? urls.get(q._id) : await ctx.storage.getUrl(q.media!.storageId!)) : undefined;
      return {
        _id: q._id,
        direction: q.direction,
        kind: q.kind,
        body: q.media ? (q.media.caption ?? "") : q.body,
        mediaType: q.media?.type,
        filename: q.media?.filename,
        thumbUrl: thumbUrl ?? undefined,
      };
    };
    const quoted = new Map<string, Awaited<ReturnType<typeof quotedOf>>>();
    for (const m of rows) if (m.contextWaMessageId) quoted.set(m._id, await quotedOf(m));
    const marks = (m: Doc<"messages">) => {
      const r = m.waMessageId ? reactions.get(m.waMessageId) : undefined;
      return r && (r.theirs || r.ours) ? { theirs: r.theirs || undefined, ours: r.ours || undefined } : undefined;
    };
    return rows.reverse().map((m) => ({
      _id: m._id,
      direction: m.direction,
      kind: m.kind,
      body: m.body,
      quoted: quoted.get(m._id),
      reactions: marks(m),
      forwarded: m.forwarded,
      // WhatsApp knows this message, so it can be answered (and, when the contact sent it, reacted to)
      onWhatsApp: !!m.waMessageId,
      media: m.media
        ? {
            type: m.media.type,
            mime: m.media.mime,
            filename: m.media.filename,
            caption: m.media.caption,
            size: m.media.size,
            // a stored file whose link is gone counts as failed
            state: m.media.state === "done" && !urls.get(m._id) ? ("failed" as const) : m.media.state,
            url: urls.get(m._id) ?? undefined,
            canRetry: m.direction === "in" && !!m.media.waMediaId && m.media.state === "failed",
          }
        : undefined,
      location: m.location,
      contacts: m.contacts,
      buttons: m.buttons,
      listLabel: m.chat?.kind === "list" ? m.chat.label : undefined,
      linkUrl: m.chat?.kind === "url" ? m.chat.url : undefined,
      buttonTypes: m.buttonTypes,
      headerText: m.headerText,
      footer: m.footer,
      buttonPayload: m.buttonPayload,
      flowAnswers: m.flowAnswers,
      flowSource: m.flowSource,
      status: m.status,
      errorCode: m.errorCode,
      errorMessage: m.errorMessage,
      sentByEmail: m.sentByEmail,
      sentByName: m.direction === "out" ? m.sentByEmail ?? "فريق التطبيق" : undefined,
      errorArabic: m.errorCode || m.errorMessage ? errorArabic(m.errorCode, m.errorMessage) : undefined,
      sendState: m.sendState,
      pricingCategory: m.pricingCategory,
      billable: m.billable,
      campaignId: m.campaignId,
      templateId: m.templateId,
      createdAt: m.createdAt,
      statusAt: m.statusAt,
    }));
  },
});

/** Per-message timeline: queued/blocked, accepted by Meta, sent, delivered, read, failed (with reason)... */
export const messageEvents = query({
  args: { messageId: v.id("messages") },
  handler: async (ctx, { messageId }) => {
    await requireInboxAccess(ctx);
    const msg = await ctx.db.get(messageId);
    if (!msg || !(await ctx.db.get(msg.conversationId))) return [];
    const rows = await ctx.db
      .query("messageEvents")
      .withIndex("by_message", (q) => q.eq("messageId", messageId))
      .collect();
    return rows.map((e) => ({
      _id: e._id,
      status: e.status,
      source: e.source,
      at: e.at,
      receivedAt: e.receivedAt,
      errorCode: e.errorCode,
      errorTitle: e.errorTitle,
      errorMessage: e.errorMessage,
      errorDetails: e.errorDetails,
      errorArabic: e.errorCode || e.errorMessage ? errorArabic(e.errorCode, e.errorMessage) : undefined,
      repeats: e.repeats,
      pricingCategory: e.pricingCategory,
      pricingModel: e.pricingModel,
      pricingType: e.pricingType,
      billable: e.billable,
      conversationOriginType: e.conversationOriginType,
      sendState: e.sendState,
    }));
  },
});

export const markRead = mutation({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    await requireInboxAccess(ctx);
    const c = await ctx.db.get(conversationId);
    if (c && c.unreadCount !== 0) await ctx.db.patch(conversationId, { unreadCount: 0 });
    return null;
  },
});

// ---------------- deleting (admin only) ----------------

export const KEEP_REAL_SEND = "في هذه المحادثة رسالة قالب أُرسلت لرقم حقيقي؛ تبقى محفوظة حتى لا يُرسل له القالب مرتين";
export const KEEP_IN_FLIGHT = "في هذه المحادثة رسالة قيد الإرسال الآن؛ انتظر قليلاً ثم احذف";

/**
 * May this conversation be deleted? Never while a message is on its way, and never when it holds a
 * NON-TEST template attempt that counts for the duplicate rule (that record is what stops a second send).
 */
async function deletable(ctx: QueryCtx, conversationId: Id<"conversations">) {
  const c = await ctx.db.get(conversationId);
  if (c?.blockedAt || (c?.blockPendingAt && c.blockPendingAt > Date.now() - 60_000)) {
    return { ok: false as const, reason: "ألغِ حظر جهة الاتصال قبل حذف المحادثة", msgs: [] };
  }
  const msgs = await ctx.db
    .query("messages")
    .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
    .collect();
  const campaigns = new Map<Id<"campaigns">, boolean>();
  for (const m of msgs) {
    if (m.direction !== "out") continue;
    if (m.status === "queued" || m.status === "dispatching") return { ok: false as const, reason: KEEP_IN_FLIGHT, msgs };
    if (!m.templateId || m.isTest) continue;
    if (m.campaignId) {
      if (!campaigns.has(m.campaignId)) campaigns.set(m.campaignId, (await ctx.db.get(m.campaignId))?.testMode === true);
      if (campaigns.get(m.campaignId)) continue; // older test rows without the flag
    }
    if (messageCountsAs(m) !== "none") return { ok: false as const, reason: KEEP_REAL_SEND, msgs };
  }
  return { ok: true as const, msgs };
}

/** Delete one conversation with its messages and their status history. Returns how many rows went. */
async function removeConversation(ctx: MutationCtx, conv: Doc<"conversations">, msgs: Doc<"messages">[]) {
  let n = 1;
  for (const m of msgs) {
    const events = await ctx.db
      .query("messageEvents")
      .withIndex("by_message", (q) => q.eq("messageId", m._id))
      .collect();
    for (const e of events) await ctx.db.delete(e._id);
    // A campaign row keeps its own status and Meta id; only the pointer to the deleted message goes.
    if (m.recipientId) {
      const r = await ctx.db.get(m.recipientId);
      if (r && r.messageId === m._id) await ctx.db.patch(r._id, { messageId: undefined });
    }
    // File lifetime belongs to the host. A storage id can also be used by a template or another chat.
    await ctx.db.delete(m._id);
    n += 1 + events.length;
  }
  await ctx.db.delete(conv._id);
  return n;
}

/** Admin: delete one conversation (swipe in the list). */
export const deleteConversation = mutation({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    const me = await requireAdmin(ctx);
    const conv = await ctx.db.get(conversationId);
    if (!conv) throw userError(NOT_FOUND);
    const d = await deletable(ctx, conversationId);
    if (!d.ok) throw userError(d.reason);
    const rows = await removeConversation(ctx, conv, d.msgs);
    await audit(ctx, me.email, "conversation.delete", `${maskPhone(conv.phone)}: ${d.msgs.length} رسالة`);
    return { messages: d.msgs.length, rows };
  },
});

export const conversationForSend = internalQuery({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    const c = await ctx.db.get(conversationId);
    if (!c) return null;
    const contact = await contactByPhone(ctx, c.phone);
    return {
      phone: c.phone,
      windowOpen: windowOpen(c.lastInboundAt, Date.now()),
      // A number that is not a contact is greeted neutrally, never by its WhatsApp profile name.
      greetingName: contact ? contact.greetingName?.trim() || contact.name : undefined,
    };
  },
});

/** Plan-stage duplicate check for a manual template send (test mode: exempt, only the test number is reachable). */
export const templateSendCheck = internalQuery({
  args: { phone: v.string(), templateId: v.id("templates") },
  handler: async (ctx, { phone, templateId }) => {
    const template = await ctx.db.get(templateId);
    if (!template) return { ok: false as const, code: "no_template" };
    const settings = await ctx.db.query("settings").first();
    if (settings?.testMode !== false) return { ok: true as const };
    const el = await sendEligibility(ctx, { phone, template, stage: "plan" });
    return el.ok ? { ok: true as const } : { ok: false as const, code: el.code, reason: el.reason };
  },
});

/** The message an emoji goes on: one the contact sent, that WhatsApp knows, in an existing conversation. */
export const messageForReaction = internalQuery({
  args: { messageId: v.id("messages") },
  handler: async (ctx, { messageId }) => {
    const m = await ctx.db.get(messageId);
    if (!m) return null;
    const c = await ctx.db.get(m.conversationId);
    if (!c) return null;
    return {
      conversationId: c._id,
      phone: c.phone,
      windowOpen: windowOpen(c.lastInboundAt, Date.now()),
      reactable: m.direction === "in" && !!m.waMessageId && m.kind !== "reaction",
    };
  },
});

export const NOT_REACTABLE = "واتساب يسمح بالتفاعل مع رسائل الطرف الآخر فقط";

/** Put an emoji on a contact's message, as in WhatsApp; an empty emoji takes ours off. Same rules as a text reply. */
export const react = action({
  args: { messageId: v.id("messages"), emoji: v.string() },
  handler: async (ctx, { messageId, emoji }): Promise<SendResult> => {
    const me = await requireInboxAccess(ctx);
    const e = emoji.trim();
    if (e && !isSingleEmoji(e)) throw userError("اختر رمزًا تعبيريًا واحدًا");
    const m = await ctx.runQuery(internal.inbox.messageForReaction, { messageId });
    if (!m) throw userError(NOT_FOUND);
    if (!m.reactable) throw userError(NOT_REACTABLE);
    if (!m.windowOpen) throw userError("مرّت 24 ساعة على آخر رسالة من هذا الرقم؛ لا يمكن التفاعل الآن");
    return await ctx.runAction(internal.whatsapp.send.send, {
      to: m.phone,
      content: { type: "reaction", messageId, emoji: e },
      sentByEmail: me.email,
      actorUserId: me.userId,
      conversationId: m.conversationId,
    });
  },
});

export const sendText = action({
  args: { conversationId: v.id("conversations"), text: v.string(), replyTo: v.optional(v.id("messages")), previewUrl: v.optional(v.boolean()) },
  handler: async (ctx, { conversationId, text, replyTo, previewUrl }): Promise<SendResult> => {
    const me = await requireInboxAccess(ctx);
    const body = text.trim();
    if (!body) throw userError("الرسالة فارغة");
    if (body.length > 4096) throw userError("الرسالة أطول من 4096 حرفاً");
    const c = await ctx.runQuery(internal.inbox.conversationForSend, { conversationId });
    if (!c) throw userError(NOT_FOUND);
    if (!c.windowOpen) throw userError("مرّت 24 ساعة على آخر رسالة من هذا الرقم؛ لا يمكن إرسال نص حر، أرسل قالباً معتمداً");
    return await ctx.runAction(internal.whatsapp.send.send, {
      to: c.phone,
      content: { type: "text", text: body, replyTo, previewUrl },
      sentByEmail: me.email,
      actorUserId: me.userId,
      conversationId,
    });
  },
});

export const sendChat = action({
  args: { conversationId: v.id("conversations"), chat: vChat, replyTo: v.optional(v.id("messages")) },
  handler: async (ctx, { conversationId, chat, replyTo }): Promise<SendResult> => {
    const me = await requireInboxAccess(ctx);
    const c = await ctx.runQuery(internal.inbox.conversationForSend, { conversationId });
    if (!c) throw userError(NOT_FOUND);
    if (!c.windowOpen) throw userError("مرّت 24 ساعة على آخر رسالة من هذا الرقم؛ أرسل قالبًا معتمدًا");
    const invalid = chatError(chat);
    if (invalid) throw userError(invalid);
    return await ctx.runAction(internal.whatsapp.send.send, {
      to: c.phone,
      content: { type: "interactive", chat, replyTo },
      sentByEmail: me.email,
      actorUserId: me.userId,
      conversationId,
    });
  },
});

/** Where the chat uploads a file before sending it (anyone who may reply). */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireInboxAccess(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

export const uploadInfo = internalQuery({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => {
    const f = await ctx.db.system.get(storageId);
    return f ? { size: f.size, contentType: f.contentType } : null;
  },
});

/** Reply with a file (picture, video, sound or document). Same rules as a text reply: open 24-hour window, same send lock. */
export const sendMedia = action({
  args: {
    as: v.optional(v.union(v.literal("voice"), v.literal("sticker"))),
    conversationId: v.id("conversations"),
    storageId: v.id("_storage"),
    caption: v.optional(v.string()),
    filename: v.optional(v.string()),
    replyTo: v.optional(v.id("messages")),
  },
  handler: async (ctx, { conversationId, storageId, caption, filename, replyTo, as }): Promise<SendResult> => {
    const me = await requireInboxAccess(ctx);
    const c = await ctx.runQuery(internal.inbox.conversationForSend, { conversationId });
    if (!c) throw userError(NOT_FOUND);
    if (!c.windowOpen) throw userError("مرّت 24 ساعة على آخر رسالة من هذا الرقم؛ لا يمكن إرسال ملف، أرسل قالباً معتمداً");
    const info = await ctx.runQuery(internal.inbox.uploadInfo, { storageId });
    if (!info) throw userError("تعذّر رفع الملف؛ حاول مرة أخرى");
    // A caller-supplied storage id is not proof of upload ownership. In
    // particular, a mismatched voice/sticker flag must never delete the file.
    const kind = classifyUpload(info.contentType, info.size, as);
    if (!kind.ok) throw userError(kind.reason);
    if (as) {
      const file = await ctx.storage.get(storageId);
      if (!file) throw userError("تعذّر تحميل الملف");
      const issue = await specialMediaError(file, as);
      if (issue) throw userError(issue);
    }
    const text = canCaption(kind.type) ? caption?.trim() || undefined : undefined;
    if (text && text.length > MAX_CAPTION) throw userError(`الوصف أطول من ${MAX_CAPTION} حرفاً`);
    const result: SendResult = await ctx.runAction(internal.whatsapp.send.send, {
      to: c.phone,
      content: {
        type: "media",
        storageId,
        mediaType: kind.type,
        mime: info.contentType?.split(";")[0].trim() || undefined,
        size: info.size,
        caption: text,
        filename: filename?.trim().slice(0, 240) || undefined,
        replyTo,
      },
      sentByEmail: me.email,
      actorUserId: me.userId,
      conversationId,
    });
    return result;
  },
});

/** Try again to bring a contact's file from WhatsApp (after a failed copy). */
export const retryMedia = mutation({
  args: { messageId: v.id("messages") },
  handler: async (ctx, { messageId }) => {
    await requireInboxAccess(ctx);
    const m = await ctx.db.get(messageId);
    if (!m || !(await ctx.db.get(m.conversationId))) throw userError(NOT_FOUND);
    const ok: boolean = await ctx.runMutation(internal.whatsapp.media.retry, { messageId });
    if (!ok) throw userError("لا يمكن إعادة تحميل هذا المرفق");
    return null;
  },
});

export const sendTemplate = action({
  args: { conversationId: v.id("conversations"), templateId: v.id("templates"), confirmDuplicate: v.optional(v.boolean()) },
  handler: async (ctx, { conversationId, templateId, confirmDuplicate }): Promise<SendResult> => {
    const me = await requireStaff(ctx);
    const c = await ctx.runQuery(internal.inbox.conversationForSend, { conversationId });
    if (!c) throw userError(NOT_FOUND);
    const t = await ctx.runQuery(internal.templates.getInternal, { id: templateId });
    if (!t) throw userError("القالب غير موجود");
    if (t.status !== "APPROVED") throw userError("لا يمكن الإرسال إلا بقالب معتمد من واتساب");
    if (t.buttonsPending) throw userError(TEMPLATE_UNCONFIRMED);
    const check = await ctx.runQuery(internal.inbox.templateSendCheck, { phone: c.phone, templateId });
    if (!check.ok && !confirmDuplicate) {
      throw new ConvexError({ message: DUPLICATE_TEMPLATE, code: "duplicate", reason: "reason" in check ? (check.reason ?? "sent") : "sent" });
    }
    return await ctx.runAction(internal.whatsapp.send.send, {
      to: c.phone,
      content: { type: "template", templateId, greetingName: c.greetingName?.trim() || (t.language.startsWith("en") ? "Customer" : NEUTRAL_GREETING) },
      sentByEmail: me.email,
      duplicateConfirmed: !check.ok && confirmDuplicate ? true : undefined,
      actorUserId: me.userId,
      conversationId,
    });
  },
});
