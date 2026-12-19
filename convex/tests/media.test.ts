// @vitest-environment edge-runtime
// Files contacts send us and how we send files back. fetch is mocked; all data is made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { ACCEPTED, ADMIN, contact, mockFetch, newT, settingsRow, setEnv, signIn } from "./harness.helper";
import { applyWebhook } from "../whatsapp/webhook";
import { parseWebhook } from "../lib/webhookParse";
import { buildMediaSendPayload, classifyUpload } from "../lib/media";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const FROM = "966500000001";
const OURS = { phoneNumberId: "100000000000001", wabaId: "200000000000002" };

function inbound(message: Record<string, unknown>) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: OURS.wabaId,
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: OURS.phoneNumberId },
              contacts: [{ wa_id: FROM, profile: { name: "عميل" } }],
              messages: [{ from: FROM, timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
            },
          },
        ],
      },
    ],
  };
}

describe("parsing what a contact sends", () => {
  const one = (m: Record<string, unknown>) => parseWebhook(inbound(m), OURS).messages[0];

  it("every file type keeps its id, type, name and caption", () => {
    expect(one({ id: "w1", type: "image", image: { id: "M1", mime_type: "image/jpeg", caption: "بطاقة" } })).toMatchObject({
      kind: "media",
      body: "[صورة] بطاقة",
      media: { type: "image", waMediaId: "M1", mime: "image/jpeg", caption: "بطاقة" },
    });
    expect(one({ id: "w2", type: "audio", audio: { id: "M2", mime_type: "audio/ogg; codecs=opus", voice: true } }).media).toMatchObject({ type: "voice", mime: "audio/ogg" });
    expect(one({ id: "w3", type: "audio", audio: { id: "M3", mime_type: "audio/mpeg" } }).media?.type).toBe("audio");
    expect(one({ id: "w4", type: "document", document: { id: "M4", mime_type: "application/pdf", filename: "ملف.pdf" } }).media).toMatchObject({ type: "document", filename: "ملف.pdf" });
    expect(one({ id: "w5", type: "video", video: { id: "M5", mime_type: "video/mp4" } }).media?.type).toBe("video");
    expect(one({ id: "w6", type: "sticker", sticker: { id: "M6", mime_type: "image/webp" } }).media?.type).toBe("sticker");
  });

  it("a place and a contact card keep their details", () => {
    expect(one({ id: "w7", type: "location", location: { latitude: 24.7, longitude: 46.6, name: "المتجر", address: "الرياض" } })).toMatchObject({
      body: "[موقع] المتجر",
      location: { latitude: 24.7, longitude: 46.6, name: "المتجر", address: "الرياض" },
    });
    expect(one({ id: "w8", type: "contacts", contacts: [{ name: { formatted_name: "سعد المثال" }, phones: [{ phone: "+966500000009" }] }] })).toMatchObject({
      body: "[جهة اتصال] سعد المثال",
      contacts: [{ name: "سعد المثال", phones: ["+966500000009"] }],
    });
  });
});

describe("copying a contact's file from WhatsApp", () => {
  it("the file is fetched with two GETs, stored, and shown in the chat with a link", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    await contact(t, 1);
    await t.run(async (ctx) => applyWebhook(ctx, inbound({ id: "wamid.IMG", type: "image", image: { id: "MEDIA1", mime_type: "image/jpeg", caption: "صورة المنتج" } })));
    const msg = await t.run(async (ctx) => (await ctx.db.query("messages").collect())[0]);
    expect(msg.media).toMatchObject({ type: "image", state: "pending", waMediaId: "MEDIA1" });

    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method });
        if (String(url).includes("MEDIA1")) return new Response(JSON.stringify({ url: "https://lookaside.example/file", mime_type: "image/jpeg", file_size: 4 }), { status: 200 });
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      }),
    );
    await t.action(internal.whatsapp.media.fetchInbound, { messageId: msg._id });
    expect(calls.map((c) => c.method ?? "GET")).toEqual(["GET", "GET"]);
    expect(calls.every((c) => !c.url.includes("/messages"))).toBe(true);

    const conv = await t.run(async (ctx) => (await ctx.db.query("conversations").collect())[0]);
    const shown = await admin.query(api.inbox.messages, { conversationId: conv._id });
    expect(shown[0].media).toMatchObject({ type: "image", state: "done", caption: "صورة المنتج", size: 4 });
    expect(shown[0].media?.url).toBeTruthy();
  });

  it("a failed copy is retried a few times, then shown as failed with a way to try again", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    await contact(t, 1);
    await t.run(async (ctx) => applyWebhook(ctx, inbound({ id: "wamid.DOC", type: "document", document: { id: "MEDIA2", mime_type: "application/pdf", filename: "a.pdf" } })));
    const msg = await t.run(async (ctx) => (await ctx.db.query("messages").collect())[0]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    for (let i = 0; i < 4; i++) await t.action(internal.whatsapp.media.fetchInbound, { messageId: msg._id });
    const conv = await t.run(async (ctx) => (await ctx.db.query("conversations").collect())[0]);
    const shown = await admin.query(api.inbox.messages, { conversationId: conv._id });
    expect(shown[0].media).toMatchObject({ state: "failed", canRetry: true, filename: "a.pdf" });
    await admin.mutation(api.inbox.retryMedia, { messageId: msg._id });
    expect((await t.run(async (ctx) => ctx.db.get(msg._id)))?.media?.state).toBe("pending");
  });
});

describe("sending a file", () => {
  it("how a file is sent follows its type and size", () => {
    expect(classifyUpload("image/jpeg", 1000)).toEqual({ ok: true, type: "image" });
    expect(classifyUpload("image/jpeg", 6 * 1024 * 1024)).toEqual({ ok: true, type: "document" });
    expect(classifyUpload("image/heic", 1000)).toEqual({ ok: true, type: "document" });
    expect(classifyUpload("video/mp4", 1000)).toEqual({ ok: true, type: "video" });
    expect(classifyUpload("audio/mpeg", 1000)).toEqual({ ok: true, type: "audio" });
    expect(classifyUpload("application/pdf", 0).ok).toBe(false);
    expect(classifyUpload("application/pdf", 101 * 1024 * 1024).ok).toBe(false);
    expect(buildMediaSendPayload("9665", { type: "audio", link: "L", caption: "x" })).toMatchObject({ type: "audio", audio: { link: "L" } });
    expect(buildMediaSendPayload("9665", { type: "document", link: "L", caption: "x", filename: "f.pdf" })).toMatchObject({ document: { link: "L", caption: "x", filename: "f.pdf" } });
  });

  it("goes through the send lock: needs an open window, is blocked in test mode, and is sent by link", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    await contact(t, 1);
    const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })));
    // no inbound message yet: the window is closed
    const conversationId = await t.run(async (ctx) => ctx.db.insert("conversations", { phone: FROM, lastMessageAt: 1, lastPreview: "", unreadCount: 0 }));
    const calls = mockFetch([ACCEPTED("wamid.OUT1")]);
    await expect(admin.action(api.inbox.sendMedia, { conversationId, storageId, caption: "تفضل" })).rejects.toThrow("24");
    expect(calls).toHaveLength(0);

    await t.run(async (ctx) => ctx.db.patch(conversationId, { lastInboundAt: Date.now() }));
    const again = await t.run(async (ctx) => ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })));
    const r = await admin.action(api.inbox.sendMedia, { conversationId, storageId: again, caption: "تفضل" });
    expect(r.status).toBe("accepted");
    expect(calls).toHaveLength(1);
    const body = calls[0].body as { to: string; type: string; image: { link: string; caption: string } };
    expect(body).toMatchObject({ to: FROM, type: "image", image: { caption: "تفضل" } });
    expect(body.image.link).toBeTruthy();

    // test mode on: a real contact is never reached, with a file either
    await t.run(async (ctx) => {
      const s = (await ctx.db.query("settings").first())!;
      await ctx.db.patch(s._id, { testMode: true });
    });
    const third = await t.run(async (ctx) => ctx.storage.store(new Blob([new Uint8Array([1])], { type: "image/png" })));
    const blocked = await admin.action(api.inbox.sendMedia, { conversationId, storageId: third });
    expect(blocked.status).toBe("blocked");
    expect(calls).toHaveLength(1);
  });
});
