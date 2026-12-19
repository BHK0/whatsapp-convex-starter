// @vitest-environment edge-runtime
// Quoted replies and reactions in both directions. All data and API calls are simulated.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { ACCEPTED, ADMIN, contact, mockFetch, newT, settingsRow, setEnv, signIn, type T } from "./harness.helper";
import { NOT_REACTABLE } from "../inbox";
import { isSingleEmoji } from "../lib/templates";

const WABA = "200000000000002";
const PHONE_ID = "100000000000001";
const PHONE = "966500000001";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const inbound = (messages: Record<string, unknown>[]) =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: WABA,
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550000000", phone_number_id: PHONE_ID },
              contacts: [{ profile: { name: "عميل" }, wa_id: PHONE }],
              messages,
            },
          },
        ],
      },
    ],
  });
const stamp = (ms: number) => String(Math.floor(ms / 1000));

/** One open chat with an inbound and an outbound message, plus a separate conversation. */
async function world(t: T) {
  await settingsRow(t, false);
  const { as: admin } = await signIn(t, ADMIN);
  const g1 = await contact(t, 1);
  const g2 = await contact(t, 2);
  const now = Date.now();
  const ids = await t.run(async (ctx) => {
    const c = await ctx.db.insert("conversations", { phone: PHONE, contactId: g1, lastInboundAt: now, lastMessageAt: now, lastPreview: "هل المتجر مفتوح؟", unreadCount: 0 });
    const theirs = await ctx.db.insert("messages", { conversationId: c, phone: PHONE, direction: "in", kind: "text", body: "هل المتجر مفتوح؟", waMessageId: "wamid.IN1", status: "received", createdAt: now - 3000 });
    const ours = await ctx.db.insert("messages", { conversationId: c, phone: PHONE, direction: "out", kind: "text", body: "نعم، حيّاكم الله", waMessageId: "wamid.OUT1", status: "delivered", sentByEmail: ADMIN, createdAt: now - 2000 });
    const other = await ctx.db.insert("conversations", { phone: "966500000002", contactId: g2, lastInboundAt: now, lastMessageAt: now, lastPreview: "مرحبا", unreadCount: 0 });
    const otherMsg = await ctx.db.insert("messages", { conversationId: other, phone: "966500000002", direction: "in", kind: "text", body: "مرحبا", waMessageId: "wamid.IN2", status: "received", createdAt: now - 1000 });
    return { c, theirs, ours, other, otherMsg };
  });
  return { admin, ids };
}

describe("quoted replies", () => {
  it("a reply names the quoted message to WhatsApp and the chat shows what it answers", async () => {
    const t = newT();
    const w = await world(t);
    const calls = mockFetch([ACCEPTED("wamid.R1")]);
    const r = await w.admin.action(api.inbox.sendText, { conversationId: w.ids.c, text: "مفتوح من التاسعة صباحًا", replyTo: w.ids.theirs });
    expect(r.status).toBe("accepted");
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ to: PHONE, type: "text", context: { message_id: "wamid.IN1" }, text: { body: "مفتوح من التاسعة صباحًا" } });
    const rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    const last = rows[rows.length - 1];
    expect(last.quoted).toMatchObject({ _id: w.ids.theirs, direction: "in", body: "هل المتجر مفتوح؟" });
    expect(rows[0].quoted).toBeUndefined();
    expect(rows.every((m) => m.onWhatsApp)).toBe(true);
  });

  it("a plain message carries no context, and a message of another conversation is never quoted", async () => {
    const t = newT();
    const w = await world(t);
    const calls = mockFetch([ACCEPTED("wamid.P1"), ACCEPTED("wamid.P2")]);
    await w.admin.action(api.inbox.sendText, { conversationId: w.ids.c, text: "أهلًا" });
    await w.admin.action(api.inbox.sendText, { conversationId: w.ids.c, text: "مرحبًا", replyTo: w.ids.otherMsg });
    expect(calls).toHaveLength(2);
    expect(calls[0].body).not.toHaveProperty("context");
    expect(calls[1].body).not.toHaveProperty("context");
    const rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows.slice(-2).map((m) => m.quoted)).toEqual([undefined, undefined]);
  });

  it("a contact's reply to one of our messages is stored with what it quotes; a forwarded one is marked", async () => {
    const t = newT();
    const w = await world(t);
    const now = Date.now();
    await t.mutation(internal.whatsapp.webhook.ingest, {
      body: inbound([
        { from: PHONE, id: "wamid.IN3", timestamp: stamp(now), type: "text", context: { from: "15550000000", id: "wamid.OUT1" }, text: { body: "شكرًا" } },
        { from: PHONE, id: "wamid.IN4", timestamp: stamp(now + 1000), type: "text", context: { forwarded: true }, text: { body: "موقع المتجر" } },
      ]),
    });
    const rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    const reply = rows.find((m) => m.body === "شكرًا")!;
    expect(reply.quoted).toMatchObject({ _id: w.ids.ours, direction: "out", body: "نعم، حيّاكم الله" });
    const fwd = rows.find((m) => m.body === "موقع المتجر")!;
    expect(fwd.forwarded).toBe(true);
    expect(fwd.quoted).toBeUndefined();
  });
});

describe("emoji reactions", () => {
  it("our reaction goes to WhatsApp for the contact's message, shows on it, and is not a bubble", async () => {
    const t = newT();
    const w = await world(t);
    const calls = mockFetch([ACCEPTED("wamid.RX1"), ACCEPTED("wamid.RX2"), ACCEPTED("wamid.RX3")]);
    const r = await w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "👍" });
    expect(r.status).toBe("accepted");
    expect(calls[0].body).toEqual({ messaging_product: "whatsapp", recipient_type: "individual", to: PHONE, type: "reaction", reaction: { message_id: "wamid.IN1", emoji: "👍" } });
    let rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows).toHaveLength(2);
    expect(rows[0].reactions).toEqual({ theirs: undefined, ours: "👍" });
    const fetchPage = () => w.admin.query(api.inbox.conversations, { paginationOpts: { cursor: null, numItems: 10 } });
    let list = (await fetchPage()).page;
    let row = list.find((c) => c._id === w.ids.c)!;
    expect(row.lastPreview).toBe("تفاعلت بـ 👍 على: «هل المتجر مفتوح؟»");
    expect(row.lastDirection).toBeUndefined();
    expect(row.unreadCount).toBe(0);

    // changing it replaces it; an empty emoji takes it off and the list shows the last message again
    await w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "❤️" });
    rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows[0].reactions?.ours).toBe("❤️");
    await w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "" });
    expect(calls[2].body).toMatchObject({ type: "reaction", reaction: { message_id: "wamid.IN1", emoji: "" } });
    rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows).toHaveLength(2);
    expect(rows[0].reactions).toBeUndefined();
    list = (await fetchPage()).page;
    row = list.find((c) => c._id === w.ids.c)!;
    expect(row.lastPreview).toBe("نعم، حيّاكم الله");
    expect(row).toMatchObject({ lastDirection: "out", lastStatus: "delivered" });
  });

  it("only a contact's message can be reacted to, with one emoji, inside the 24-hour window", async () => {
    const t = newT();
    const w = await world(t);
    const calls = mockFetch([ACCEPTED("wamid.RX1")]);
    await expect(w.admin.action(api.inbox.react, { messageId: w.ids.ours, emoji: "👍" })).rejects.toThrow(NOT_REACTABLE);
    await expect(w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "نعم" })).rejects.toThrow();
    await expect(w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "👍👍" })).rejects.toThrow();
    await t.run(async (ctx) => ctx.db.patch(w.ids.c, { lastInboundAt: Date.now() - 25 * 60 * 60 * 1000 }));
    await expect(w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "👍" })).rejects.toThrow("24");
    expect(calls).toHaveLength(0);
    expect(await t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.kind === "reaction").length)).toBe(0);
  });

  it("a reaction WhatsApp refuses does not show", async () => {
    const t = newT();
    const w = await world(t);
    mockFetch([{ status: 400, json: { error: { code: 131009, message: "Parameter value is not valid" } } }]);
    const r = await w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "👍" });
    expect(r.status).toBe("failed");
    const rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows[0].reactions).toBeUndefined();
  });

  it("test mode blocks a reaction to a number that is not a test number", async () => {
    const t = newT();
    const w = await world(t);
    await settingsRow(t, true);
    const calls = mockFetch([ACCEPTED("wamid.RX1")]);
    const r = await w.admin.action(api.inbox.react, { messageId: w.ids.theirs, emoji: "👍" });
    expect(r.status).toBe("blocked");
    expect(calls).toHaveLength(0);
    const rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows[0].reactions).toBeUndefined();
  });

  it("the contact's reaction lands on our message without an unread count; taking it off clears it", async () => {
    const t = newT();
    const w = await world(t);
    const now = Date.now() + 1000;
    await t.mutation(internal.whatsapp.webhook.ingest, {
      body: inbound([{ from: PHONE, id: "wamid.RIN1", timestamp: stamp(now), type: "reaction", reaction: { message_id: "wamid.OUT1", emoji: "🙏" } }]),
    });
    let rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows).toHaveLength(2);
    expect(rows[1].reactions).toEqual({ theirs: "🙏", ours: undefined });
    let row = (await w.admin.query(api.inbox.conversations, { paginationOpts: { cursor: null, numItems: 10 } })).page.find((c) => c._id === w.ids.c)!;
    expect(row.unreadCount).toBe(0);
    expect(row.lastPreview).toBe("تفاعل بـ 🙏 على: «نعم، حيّاكم الله»");

    // the same webhook again changes nothing; a removal (no emoji) clears the mark
    await t.mutation(internal.whatsapp.webhook.ingest, {
      body: inbound([{ from: PHONE, id: "wamid.RIN1", timestamp: stamp(now), type: "reaction", reaction: { message_id: "wamid.OUT1", emoji: "🙏" } }]),
    });
    await t.mutation(internal.whatsapp.webhook.ingest, {
      body: inbound([{ from: PHONE, id: "wamid.RIN2", timestamp: stamp(now + 2000), type: "reaction", reaction: { message_id: "wamid.OUT1" } }]),
    });
    rows = await w.admin.query(api.inbox.messages, { conversationId: w.ids.c });
    expect(rows).toHaveLength(2);
    expect(rows[1].reactions).toBeUndefined();
    row = (await w.admin.query(api.inbox.conversations, { paginationOpts: { cursor: null, numItems: 10 } })).page.find((c) => c._id === w.ids.c)!;
    expect(row.lastPreview).toBe("نعم، حيّاكم الله");
    expect(row.unreadCount).toBe(0);
  });

  it("isSingleEmoji accepts one emoji with its modifiers and nothing else", () => {
    for (const ok of ["👍", "❤️", "🙏🏽", "👨‍👩‍👧", "🇸🇦", "✅"]) expect(isSingleEmoji(ok), ok).toBe(true);
    for (const no of ["", "a", "نعم", "👍👍", "👍 ", "1", "ok👍"]) expect(isSingleEmoji(no), no).toBe(false);
  });
});
