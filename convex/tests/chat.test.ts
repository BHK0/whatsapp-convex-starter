// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../_generated/api";
import { buildChatPayload, chatError } from "../lib/chat";
import { specialMediaError } from "../lib/media";
import { ACCEPTED, ADMIN, MEMBER, approvedTemplate, contact, mockFetch, newT, settingsRow, setEnv, signIn } from "./harness.helper";

const phone = "966500000001";
const text = "اختر الموعد";
const choices = ["الخميس", "الجمعة"];

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup() {
  const t = newT();
  await settingsRow(t, false);
  const { as: admin } = await signIn(t, ADMIN);
  const [conversationId, messageId] = await t.run(async (ctx) => {
    const now = Date.now();
    const conversationId = await ctx.db.insert("conversations", { phone, lastInboundAt: now, lastMessageAt: now, unreadCount: 1, lastPreview: "أهلًا" });
    const messageId = await ctx.db.insert("messages", {
      conversationId, phone, direction: "in", kind: "text", body: "أهلًا", waMessageId: "wamid.IN", status: "received", createdAt: now,
    });
    return [conversationId, messageId] as const;
  });
  return { t, admin, conversationId, messageId };
}

describe("WhatsApp reply cards", () => {
  it("uses the send lock and stores the same location, contact, choices and flow shown in chat", async () => {
    const { admin, conversationId, messageId } = await setup();
    const calls = mockFetch(Array.from({ length: 6 }, (_, i) => ACCEPTED("wamid." + i)));
    await admin.action(api.inbox.sendChat, { conversationId, chat: { kind: "location", latitude: 24.5, longitude: 45.2, name: "المتجر" }, replyTo: messageId });
    await admin.action(api.inbox.sendChat, { conversationId, chat: { kind: "contact", name: "سالم", phone: "+" + phone } });
    const r = await admin.action(api.inbox.sendChat, { conversationId, chat: { kind: "buttons", choices, text } });
    const flow = await admin.action(api.inbox.sendChat, { conversationId, chat: { kind: "flow", text, flowId: "896123", label: "تسجيل", screen: "START" } });
    await admin.action(api.inbox.sendText, { conversationId, text: "https://example.org", previewUrl: true });
    expect(r.status).toBe("accepted");
    expect(calls[0].body).toMatchObject({ type: "location", to: phone, context: { message_id: "wamid.IN" }, location: { latitude: 24.5, name: "المتجر" } });
    expect(calls[1].body).toMatchObject({ type: "contacts", contacts: [{ name: { first_name: "سالم" }, phones: [{ phone: "+" + phone }] }] });
    expect(calls[2].body).toMatchObject({ type: "interactive", interactive: { type: "button", action: {
      buttons: choices.map((title, i) => ({ type: "reply", reply: { title, id: "chat:" + r.messageId + ":" + i } })),
    } } });
    expect(calls[3].body).toMatchObject({ interactive: { type: "flow", action: { parameters: { flow_message_version: "3", flow_id: "896123", flow_action_payload: { screen: "START" }, flow_token: flow.messageId } } } });
    expect(calls[4].body).toMatchObject({ text: { preview_url: true } });
    const shown = await admin.query(api.inbox.messages, { conversationId });
    expect(shown.find((m) => m.location)?.location?.longitude).toBe(45.2);
    expect(shown.find((m) => m.contacts)?.contacts?.[0].phones).toEqual(["+" + phone]);
    expect(shown.find((m) => m._id === r.messageId)?.buttons).toEqual(choices);
  });

  it("builds Meta's list, request and CTA actions, refusing invalid coordinates, links or choice sets", () => {
    const rows = Array.from({ length: 10 }, (_, i) => String(i));
    const list = { kind: "list", text, label: "الوقت", choices: rows } as const;
    expect(chatError(list)).toBeNull();
    expect(buildChatPayload(phone, list, "m")).toMatchObject({ interactive: { type: "list", action: { button: "الوقت", sections: [{ rows: rows.map((title, i) => ({ id: "chat:m:" + i, title })) }] } } });
    expect(buildChatPayload(phone, { kind: "url", text, label: "افتح", url: "https://example.org" }, "m")).toMatchObject({ interactive: { type: "cta_url", action: { name: "cta_url", parameters: { display_text: "افتح", url: "https://example.org" } } } });
    expect(buildChatPayload(phone, { kind: "requestPhone", text }, "m")).toMatchObject({ interactive: { type: "request_contact_info", action: { name: "request_contact_info" } } });
    expect(buildChatPayload(phone, { kind: "requestLocation", text }, "m")).toMatchObject({ interactive: { type: "location_request_message", action: { name: "send_location" } } });
    expect(chatError({ ...list, choices: [...rows, "10"] })).toBeTruthy();
    expect(chatError({ kind: "buttons", text, choices: rows })).toBeTruthy();
    expect(chatError({ kind: "buttons", text, choices: ["A", "a"] })).toBeTruthy();
    expect(chatError({ kind: "url", text, label: "صفحة", url: "javascript:alert(1)" })).toBeTruthy();
    expect(chatError({ kind: "location", latitude: NaN, longitude: 1 })).toBeTruthy();
    expect(chatError({ kind: "location", latitude: 91, longitude: 1 })).toBeTruthy();
  });

  it("enforces the service window, staff permissions and test mode for cards, activity and blocking", async () => {
    const { t, admin, conversationId, messageId } = await setup();
    const calls = mockFetch([ACCEPTED()]);
    const send = { conversationId, chat: { kind: "buttons" as const, text, choices } };
    const { as: member } = await signIn(t, MEMBER);
    await expect(t.action(api.inbox.sendChat, send)).rejects.toThrow();
    await expect(member.action(api.whatsapp.send.setBlocked, { conversationId, block: true })).rejects.toThrow();
    await settingsRow(t, true);
    expect((await admin.action(api.inbox.sendChat, send)).status).toBe("blocked");
    expect(await admin.action(api.whatsapp.send.shareActivity, { messageId, typing: false })).toBe(false);
    await expect(admin.action(api.whatsapp.send.setBlocked, { conversationId, block: true })).rejects.toThrow();
    await settingsRow(t, false);
    await t.run((ctx) => ctx.db.patch(conversationId, { lastInboundAt: Date.now() - 86400_001 }));
    await expect(admin.action(api.inbox.sendChat, send)).rejects.toThrow("24");
    await expect(admin.action(api.whatsapp.send.setBlocked, { conversationId, block: true })).rejects.toThrow("24");
    expect(await admin.action(api.whatsapp.send.shareActivity, { messageId, typing: true })).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe("native voice and stickers", () => {
  it("uses stored file links, a native voice flag and no captions", async () => {
    const { t, admin, conversationId } = await setup();
    const calls = mockFetch([ACCEPTED("wamid.VOICE"), ACCEPTED("wamid.STICKER")]);
    const ogg = new Uint8Array(190);
    ogg.set(new TextEncoder().encode("OggS"));
    ogg[26] = 1;
    ogg.set(new TextEncoder().encode("OpusHead"), 28);
    ogg[37] = 1;
    const voice = await t.run((ctx) => ctx.storage.store(new Blob([ogg], { type: "audio/ogg; codecs=opus" })));
    const sticker = await t.run((ctx) => ctx.storage.store(new Blob(["RIFF0000WEBPVP8X00000000"], { type: "image/webp" })));
    await admin.action(api.inbox.sendMedia, { conversationId, storageId: voice, as: "voice", caption: "ignored" });
    await admin.action(api.inbox.sendMedia, { conversationId, storageId: sticker, as: "sticker", caption: "ignored" });
    expect(calls[0].body).toMatchObject({ type: "audio", audio: { voice: true, link: expect.any(String) } });
    expect(calls[0].body).not.toHaveProperty("audio.caption");
    expect(calls[1].body).toMatchObject({ type: "sticker", sticker: { link: expect.any(String) } });
    expect(calls[1].body).not.toHaveProperty("sticker.caption");
    expect(await specialMediaError(new Blob(["OggS"]), "voice")).toBeTruthy();
    expect(await specialMediaError(new Blob(["RIFF0000WEBPVP8X00000000", new Uint8Array(120_000)]), "sticker")).toBeTruthy();
  });
});

describe("contact-visible activity and moderation", () => {
  it("uses a hidden contact's scoped id for interactive requests and moderation, never a guessed phone number", async () => {
    const { t, admin, conversationId } = await setup();
    const userId = "SA.12345678901234567890";
    await t.run((ctx) => ctx.db.patch(conversationId, { phone: "bsuid:" + userId }));
    const calls = mockFetch([ACCEPTED(), { status: 200, json: { block_users: { added_users: [{ input: userId }] } } }]);
    const sent = await admin.action(api.inbox.sendChat, { conversationId, chat: { kind: "requestPhone", text: "رقم التواصل" } });
    expect(sent.status).toBe("accepted");
    expect(calls[0].body).toMatchObject({ recipient: userId, interactive: { type: "request_contact_info" } });
    expect(calls[0].body).not.toHaveProperty("to");
    await admin.action(api.whatsapp.send.setBlocked, { conversationId, block: true });
    expect(calls[1].body).toMatchObject({ block_users: [{ user_id: userId }] });
    expect((await admin.query(api.inbox.conversation, { conversationId }))?.blockedAt).toBeTruthy();
  });

  it("keeps local unread separate, targets only received messages for read and typing", async () => {
    const { admin, messageId, conversationId } = await setup();
    const calls = mockFetch([{ status: 200, json: { success: true } }, { status: 200, json: { success: true } }, ACCEPTED()]);
    await admin.mutation(api.inbox.markRead, { conversationId });
    expect(calls).toHaveLength(0);
    for (const typing of [false, true]) expect(await admin.action(api.whatsapp.send.shareActivity, { messageId, typing })).toBe(true);
    const receipt = { messaging_product: "whatsapp", status: "read", message_id: "wamid.IN" };
    expect(calls[0].body).toEqual(receipt);
    expect(calls[1].body).toEqual({ ...receipt, typing_indicator: { type: "text" } });
    const out = await admin.action(api.inbox.sendText, { conversationId, text });
    expect(await admin.action(api.whatsapp.send.shareActivity, { messageId: out.messageId!, typing: false })).toBe(false);
    expect(calls).toHaveLength(3);
  });

  it("checks per-user block success, prevents sends/deletion, and unblocks via DELETE", async () => {
    const { admin, conversationId, messageId } = await setup();
    const calls = mockFetch(["failed_users", "added_users", "removed_users"].map((key) => ({
      status: 200,
      json: { block_users: { [key]: [{ input: "+" + phone }] } },
    })));
    const state = async () => (await admin.query(api.inbox.conversation, { conversationId }))?.blockedAt;
    const block = (block: boolean) => admin.action(api.whatsapp.send.setBlocked, { conversationId, block });
    await expect(block(true)).rejects.toThrow("واتساب");
    expect(await state()).toBeUndefined();
    await block(true);
    expect(await state()).toBeTruthy();
    expect(calls[1].url).toMatch(/\/block_users$/);
    expect(calls[1].body).toEqual({ messaging_product: "whatsapp", block_users: [{ user: "+" + phone }] });
    expect(await admin.action(api.whatsapp.send.shareActivity, { messageId, typing: false })).toBe(false);
    expect((await admin.action(api.inbox.sendText, { conversationId, text })).status).toBe("blocked");
    await expect(admin.mutation(api.inbox.deleteConversation, { conversationId })).rejects.toThrow("حظر");
    await block(false);
    expect(await state()).toBeUndefined();
    expect(vi.mocked(fetch).mock.calls[2][1]?.method).toBe("DELETE");
    expect(calls).toHaveLength(3);
  });
});

describe("inbox integration", () => {
  it("paginates by activity, resolves a newly saved contact and separates local unread state", async () => {
    const { t, admin, conversationId } = await setup();
    const other = await t.run(ctx => ctx.db.insert("conversations", {
      phone: "12025550100", lastMessageAt: 1, lastPreview: "", unreadCount: 0,
    }));
    const contactId = await contact(t, 1, { name: "أمل", fields: { reference: "ref" } });
    const first = await admin.query(api.inbox.conversations, { paginationOpts: { cursor: null, numItems: 1 } });
    expect(first.page).toMatchObject([{ _id: conversationId, contactName: "أمل", contactId, isTestNumber: false }]);
    expect(first.isDone).toBe(false);
    const second = await admin.query(api.inbox.conversations, { paginationOpts: { cursor: first.continueCursor, numItems: 1 } });
    expect(second.page.map(row => row._id)).toEqual([other]);
    expect(await admin.query(api.inbox.templateContext, { conversationId })).toMatchObject({ fields: { reference: "ref" } });
    expect(await admin.query(api.inbox.unread, {})).toBe(1);
    await admin.mutation(api.inbox.markRead, { conversationId });
    expect(await admin.query(api.inbox.unread, {})).toBe(0);
    await expect(t.query(api.inbox.overview, {})).rejects.toThrow();
  });

  it("personalizes an approved template, detects duplicate sends and preserves real-send history", async () => {
    const { t, admin, conversationId } = await setup();
    const templateId = await approvedTemplate(t);
    await contact(t, 1, { greetingName: "نور" });
    const calls = mockFetch([ACCEPTED("wamid.template"), ACCEPTED("wamid.again")]);
    const send = (confirmDuplicate?: boolean) => admin.action(api.inbox.sendTemplate, { conversationId, templateId, confirmDuplicate });
    expect((await send()).status).toBe("accepted");
    expect(calls[0].body).toMatchObject({ to: phone, template: {
      components: expect.arrayContaining([{ type: "body", parameters: [{ type: "text", text: "نور" }] }]),
    } });
    await expect(send()).rejects.toThrow("duplicate");
    expect(calls).toHaveLength(1);
    expect((await send(true)).status).toBe("accepted");
    expect(calls).toHaveLength(2);
    await expect(admin.mutation(api.inbox.deleteConversation, { conversationId })).rejects.toThrow();
    expect((await admin.query(api.inbox.messages, { conversationId })).filter(m => m.kind === "template")).toHaveLength(2);
  });

  it("rejects invalid media without deleting a file shared by another message", async () => {
    const { t, admin, conversationId } = await setup();
    const storageId = await t.run(ctx => ctx.storage.store(new Blob(["fixture"], { type: "image/png" })));
    const calls = mockFetch([ACCEPTED()]);
    await expect(admin.action(api.inbox.sendMedia, { conversationId, storageId, as: "voice" })).rejects.toThrow();
    expect(calls).toHaveLength(0);
    expect((await admin.action(api.inbox.sendMedia, { conversationId, storageId })).status).toBe("accepted");
    const { as: member } = await signIn(t, MEMBER);
    await expect(member.mutation(api.inbox.deleteConversation, { conversationId })).rejects.toThrow();
    await admin.mutation(api.inbox.deleteConversation, { conversationId });
    expect(await t.run(ctx => ctx.storage.getUrl(storageId))).toBeTruthy();
  });
});
