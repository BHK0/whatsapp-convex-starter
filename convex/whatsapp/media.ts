// Copies a file a contact sent us from Meta into our own storage. Read-only at Meta (GET only):
// nothing here sends a message. Sending lives only in ./send.ts.
import { v } from "convex/values";
import { internalAction, internalQuery } from "../_generated/server";
import { internalMutation } from "../_generated/server";
import { internal } from "../_generated/api";
import { GRAPH } from "./graph";
import { vMessageId } from "../schema";

/** Larger files are not copied (an action holds the whole file in memory). */
export const MAX_INBOUND_BYTES = 30 * 1024 * 1024;
const MAX_ATTEMPTS = 4;
const RETRY_MS = [0, 20_000, 120_000, 600_000];

export const pendingMedia = internalQuery({
  args: { messageId: vMessageId },
  handler: async (ctx, { messageId }) => {
    const m = await ctx.db.get(messageId);
    if (!m || m.direction !== "in" || !m.media || m.media.state === "done" || !m.media.waMediaId) return null;
    return { waMediaId: m.media.waMediaId, attempts: m.media.attempts ?? 0 };
  },
});

export const setMedia = internalMutation({
  args: {
    messageId: vMessageId,
    state: v.union(v.literal("done"), v.literal("failed"), v.literal("too_large")),
    storageId: v.optional(v.id("_storage")),
    mime: v.optional(v.string()),
    size: v.optional(v.number()),
    retry: v.optional(v.boolean()),
  },
  handler: async (ctx, a) => {
    const m = await ctx.db.get(a.messageId);
    // The message was deleted meanwhile (or already has its file): drop the copy we just made.
    if (!m?.media || m.media.state === "done") {
      if (a.storageId) await ctx.storage.delete(a.storageId);
      return;
    }
    const attempts = (m.media.attempts ?? 0) + 1;
    const again = a.state === "failed" && a.retry !== false && attempts < MAX_ATTEMPTS;
    await ctx.db.patch(a.messageId, {
      media: {
        ...m.media,
        state: again ? "pending" : a.state,
        storageId: a.storageId ?? m.media.storageId,
        mime: a.mime ?? m.media.mime,
        size: a.size ?? m.media.size,
        attempts,
      },
    });
    if (again) await ctx.scheduler.runAfter(RETRY_MS[attempts] ?? 600_000, internal.whatsapp.media.fetchInbound, { messageId: a.messageId });
  },
});

/** Ask for the file again (the chat's "try again" on a failed attachment). */
export const retry = internalMutation({
  args: { messageId: vMessageId },
  handler: async (ctx, { messageId }) => {
    const m = await ctx.db.get(messageId);
    if (!m?.media || m.direction !== "in" || !m.media.waMediaId || m.media.state === "done" || m.media.state === "too_large") return false;
    await ctx.db.patch(messageId, { media: { ...m.media, state: "pending", attempts: 0 } });
    await ctx.scheduler.runAfter(0, internal.whatsapp.media.fetchInbound, { messageId });
    return true;
  },
});

export const fetchInbound = internalAction({
  args: { messageId: vMessageId },
  handler: async (ctx, { messageId }) => {
    const want = await ctx.runQuery(internal.whatsapp.media.pendingMedia, { messageId });
    if (!want) return;
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    if (!token) {
      await ctx.runMutation(internal.whatsapp.media.setMedia, { messageId, state: "failed", retry: false });
      return;
    }
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const metaRes = await fetch(`${GRAPH}/${encodeURIComponent(want.waMediaId)}`, { headers });
      const meta = (await metaRes.json()) as { url?: string; mime_type?: string; file_size?: number | string };
      if (!metaRes.ok || !meta.url) throw new Error(`media lookup failed (${metaRes.status})`);
      const size = Number(meta.file_size);
      const mime = meta.mime_type?.split(";")[0].trim();
      if (Number.isFinite(size) && size > MAX_INBOUND_BYTES) {
        await ctx.runMutation(internal.whatsapp.media.setMedia, { messageId, state: "too_large", mime, size });
        return;
      }
      const fileRes = await fetch(meta.url, { headers });
      if (!fileRes.ok) throw new Error(`media download failed (${fileRes.status})`);
      const bytes = await fileRes.arrayBuffer();
      if (bytes.byteLength > MAX_INBOUND_BYTES) {
        await ctx.runMutation(internal.whatsapp.media.setMedia, { messageId, state: "too_large", mime, size: bytes.byteLength });
        return;
      }
      const storageId = await ctx.storage.store(new Blob([bytes], { type: mime || "application/octet-stream" }));
      await ctx.runMutation(internal.whatsapp.media.setMedia, { messageId, state: "done", storageId, mime, size: bytes.byteLength });
    } catch (e) {
      // Never log the URL or the token; the reason is enough.
      console.error("inbound media", messageId, e instanceof Error ? e.message : "error");
      await ctx.runMutation(internal.whatsapp.media.setMedia, { messageId, state: "failed" });
    }
  },
});
