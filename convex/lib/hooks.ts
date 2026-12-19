import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { InboundMessage } from "./webhookParse";
import { canonicalPhone } from "./identity";
import { windowOpen } from "./store";

// Opt in by adding exact quick-reply payload -> response pairs in the clone.
// Never use a client-supplied payload or Flow answer as authority for a privileged action.
const responses = new Map<string, string>();
const cooldownMs = 12 * 60 * 60 * 1000;

function automaticReply(message: Doc<"messages">) {
  return message.direction === "in" && message.buttonPayload
    ? responses.get(message.buttonPayload)?.trim() : undefined;
}

/** Runs in the webhook transaction, once per new inbound WhatsApp message ID. */
export async function onInbound(ctx: MutationCtx, id: Id<"messages">, event: InboundMessage, noSend = false) {
  // Link a Flow only to our own outbound message for the same address.
  if (event.flow?.token) {
    const sourceId = ctx.db.normalizeId("messages", event.flow.token);
    const source = sourceId && await ctx.db.get(sourceId);
    if (source && source.direction === "out" && await canonicalPhone(ctx, source.phone) === event.phone &&
        source.buttonTypes?.includes("FLOW") && source.waMessageId &&
        (!event.contextWaMessageId || event.contextWaMessageId === source.waMessageId)) {
      await ctx.db.patch(id, { flowSource: source._id });
    }
  }

  if (noSend || !responses.size || !event.buttonPayload) return;
  const message = await ctx.db.get(id);
  if (!message) return;
  const text = automaticReply(message);
  const chat = await ctx.db.get(message.conversationId);
  const now = Date.now();
  if (!text || !chat || chat.lastInboundAt !== event.at || !windowOpen(event.at, now) ||
      (chat.lastAutoReplyAt ?? 0) > now - cooldownMs) return;
  await ctx.db.patch(chat._id, { lastAutoReplyAt: now });
  await ctx.scheduler.runAfter(0, internal.whatsapp.send.send, {
    to: message.phone, content: { type: "text", text }, sentByEmail: "auto-reply",
    conversationId: chat._id, autoReplyFor: id,
  });
}

export async function autoReplyStillValid(ctx: QueryCtx, id: Id<"messages">, phone: string, text: string) {
  const message = await ctx.db.get(id);
  if (!message || message.phone !== phone || !text || automaticReply(message) !== text) return false;
  const chat = await ctx.db.get(message.conversationId);
  return chat?.phone === phone && chat.lastInboundAt === message.createdAt;
}
