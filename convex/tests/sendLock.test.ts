// @vitest-environment edge-runtime
// Behavioural tests of the send lock and campaigns, on convex-test with a mocked fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ACCEPTED, ADMIN, approvedTemplate, contact, mockFetch, newT, settingsRow, setEnv, signIn, TEST_NUMBER, type T } from "./harness.helper";
import { RESEND_PHRASE, STALE_PREVIEW } from "../campaigns";

beforeEach(() => {
  vi.useFakeTimers(); // scheduled functions only run when a test asks for it
  setEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function recipients(t: T, campaignId: Id<"campaigns">) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("campaignRecipients").collect()).filter((r) => r.campaignId === campaignId).sort((a, b) => (a.phone < b.phone ? -1 : 1)),
  );
}

async function startCampaign(_t: T, admin: Awaited<ReturnType<typeof signIn>>["as"], templateId: Id<"templates">) {
  const p = await admin.query(api.campaigns.preview, { templateId, audience: { kind: "all" } });
  const id = await admin.mutation(api.campaigns.start, { templateId, audience: { kind: "all" }, previewToken: p.previewToken });
  return { id, preview: p };
}

describe("campaign outcomes (live mode, fetch mocked)", () => {
  it("accepted awaits webhook, 5xx and 2xx-without-id -> uncertain, 4xx with error -> failed; retry and resolve", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    for (const n of [1, 2, 3, 4]) await contact(t, n);
    const calls = mockFetch([
      ACCEPTED("wamid.A1"),
      { status: 503, json: { error: { message: "busy" } } },
      { status: 400, json: { error: { code: 131026, message: "Message undeliverable" } } },
      { status: 200, json: {} },
    ]);
    const { id } = await startCampaign(t, admin, tpl);
    await t.action(internal.campaigns.work, { campaignId: id });

    expect(calls).toHaveLength(4);
    expect(calls.map((c) => (c.body as { to: string }).to)).toEqual(["966500000001", "966500000002", "966500000003", "966500000004"]);
    const rows = await recipients(t, id);
    expect(rows.map((r) => r.status)).toEqual(["accepted", "uncertain", "failed", "uncertain"]);
    const msgs = await t.run(async (ctx) => (await ctx.db.query("messages").collect()).map((m) => m.status).sort());
    expect(msgs).toEqual(["accepted", "failed", "uncertain", "uncertain"]);

    // retryFailed: only the definite failure.
    expect(await admin.mutation(api.campaigns.retryFailed, { campaignId: id })).toEqual({ requeued: 1, skippedDuplicates: 0 });
    expect((await recipients(t, id)).map((r) => r.status)).toEqual(["accepted", "uncertain", "queued", "uncertain"]);

    // resolveUncertain: resend needs the phrase; failed_no_resend is never retried.
    await expect(admin.mutation(api.campaigns.resolveUncertain, { recipientId: rows[1]._id, as: "resend" })).rejects.toThrow(RESEND_PHRASE);
    await admin.mutation(api.campaigns.resolveUncertain, { recipientId: rows[1]._id, as: "failed_no_resend" });
    await admin.mutation(api.campaigns.resolveUncertain, { recipientId: rows[3]._id, as: "resend", confirmPhrase: RESEND_PHRASE });
    const after = await recipients(t, id);
    expect(after.map((r) => [r.status, r.noResend ?? false])).toEqual([
      ["accepted", false],
      ["failed", true],
      ["queued", false],
      ["queued", false],
    ]);
    expect((await admin.mutation(api.campaigns.retryFailed, { campaignId: id })).requeued).toBe(0);
  });

  it("network error is uncertain, never failed", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await contact(t, 1);
    mockFetch(["throw"]);
    const { id } = await startCampaign(t, admin, tpl);
    await t.action(internal.campaigns.work, { campaignId: id });
    expect((await recipients(t, id))[0].status).toBe("uncertain");
  });
});

describe("dispatch gate", () => {
  it("test mode turned on after prepare: setTestMode cancels the queued message and beginDispatch refuses; no fetch", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await contact(t, 1);
    await contact(t, 42); // the test number: its queued message must survive
    const calls = mockFetch([ACCEPTED()]);
    const prepLive = await t.mutation(internal.whatsapp.send.prepare, {
      to: "966500000001",
      content: { type: "template", templateId: tpl, greetingName: "س" },
      sentByEmail: ADMIN,
    });
    const prepTest = await t.mutation(internal.whatsapp.send.prepare, {
      to: TEST_NUMBER,
      content: { type: "template", templateId: tpl, greetingName: "س" },
      sentByEmail: ADMIN,
    });
    expect(prepLive.ok && prepTest.ok).toBe(true);
    const r = await admin.mutation(api.settings.setTestMode, { on: true });
    expect(r).toMatchObject({ testMode: true, cancelledMessages: 1 });
    const gate = await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: (prepLive as { messageId: Id<"messages"> }).messageId, to: "966500000001" });
    expect(gate.ok).toBe(false);
    const gateTest = await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: (prepTest as { messageId: Id<"messages"> }).messageId, to: TEST_NUMBER });
    expect(gateTest.ok).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("test mode flipped on in the database between prepare and dispatch: the guard re-runs at the gate", async () => {
    const t = newT();
    await settingsRow(t, false);
    const tpl = await approvedTemplate(t);
    await contact(t, 1);
    const prep = await t.mutation(internal.whatsapp.send.prepare, {
      to: "966500000001",
      content: { type: "template", templateId: tpl, greetingName: "س" },
      sentByEmail: ADMIN,
    });
    await t.run(async (ctx) => {
      const s = (await ctx.db.query("settings").first())!;
      await ctx.db.patch(s._id, { testMode: true });
    });
    const gate = await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: (prep as { messageId: Id<"messages"> }).messageId, to: "966500000001" });
    expect(gate).toMatchObject({ ok: false, code: "blocked" });
  });

  it("refuses a payload recipient that differs from the message row", async () => {
    const t = newT();
    await settingsRow(t, false);
    const tpl = await approvedTemplate(t);
    const prep = await t.mutation(internal.whatsapp.send.prepare, {
      to: "966500000001",
      content: { type: "template", templateId: tpl, greetingName: "س" },
      sentByEmail: ADMIN,
    });
    const gate = await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: (prep as { messageId: Id<"messages"> }).messageId, to: "966500000009" });
    expect(gate.ok).toBe(false);
  });

  it("a malformed WHATSAPP_TEST_RECIPIENT refuses everything", async () => {
    vi.stubEnv("WHATSAPP_TEST_RECIPIENT", "0500000042"); // local form is not accepted
    const t = newT();
    await settingsRow(t, true);
    const tpl = await approvedTemplate(t);
    const calls = mockFetch([ACCEPTED()]);
    const res = await t.action(internal.whatsapp.send.send, {
      to: "0500000042",
      content: { type: "template", templateId: tpl, greetingName: "س" },
      sentByEmail: ADMIN,
    });
    expect(res.status).toBe("blocked");
    expect(calls).toHaveLength(0);
  });

  it("claims: a stale attempt cannot prepare; a paused campaign sends its claim back to the queue", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await contact(t, 1);
    const calls = mockFetch([ACCEPTED()]);
    const { id } = await startCampaign(t, admin, tpl);
    const claim = (await t.mutation(internal.campaigns.claimOne, { campaignId: id }))!;
    const base = {
      to: claim.phone,
      content: { type: "template" as const, templateId: tpl, greetingName: claim.greetingName },
      sentByEmail: ADMIN,
      campaignId: id,
      recipientId: claim.recipientId,
    };
    const wrong = await t.mutation(internal.whatsapp.send.prepare, { ...base, attemptId: "not-this-attempt" });
    expect(wrong).toMatchObject({ ok: false, result: { errorCode: "attempt_mismatch" } });
    const prep = await t.mutation(internal.whatsapp.send.prepare, { ...base, attemptId: claim.attemptId });
    expect(prep.ok).toBe(true);
    await admin.mutation(api.campaigns.pause, { campaignId: id });
    const gate = await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: (prep as { messageId: Id<"messages"> }).messageId, to: claim.phone });
    expect(gate).toMatchObject({ ok: false, code: "campaign_paused" });
    const r = (await recipients(t, id))[0];
    expect(r.status).toBe("queued");
    expect(r.attemptId).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("setTestMode(on) pauses running campaigns", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await contact(t, 1);
    const { id } = await startCampaign(t, admin, tpl);
    const r = await admin.mutation(api.settings.setTestMode, { on: true });
    expect(r).toMatchObject({ pausedCampaigns: 1 });
    expect((await t.run(async (ctx) => ctx.db.get(id)))!.status).toBe("paused");
  });
});

describe("preview token and duplicates", () => {
  it("start refuses a stale preview (template edited, test mode changed)", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await contact(t, 1);
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "all" } });
    await t.run(async (ctx) => ctx.db.patch(tpl, { updatedAt: 999 }));
    await expect(admin.mutation(api.campaigns.start, { templateId: tpl, audience: { kind: "all" }, previewToken: p.previewToken })).rejects.toThrow(STALE_PREVIEW);
    const p2 = await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "all" } });
    await contact(t, 2); // recipient list changed
    await expect(admin.mutation(api.campaigns.start, { templateId: tpl, audience: { kind: "all" }, previewToken: p2.previewToken })).rejects.toThrow(STALE_PREVIEW);
  });

  it("a phone reached (or queued) by this template in another campaign is skipped everywhere", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await contact(t, 1);
    mockFetch([ACCEPTED("wamid.X1")]);
    const { id } = await startCampaign(t, admin, tpl);
    // Queued (not yet sent) already counts.
    expect((await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "all" } })).alreadySent).toBe(1);
    await t.action(internal.campaigns.work, { campaignId: id });
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "all" } });
    expect(p).toMatchObject({ count: 0, alreadySent: 1 });
  });

  it("beginDispatch re-checks duplicates: another campaign's send in between blocks this one", async () => {
    const t = newT();
    await settingsRow(t, false);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    const g1 = await contact(t, 1);
    const calls = mockFetch([ACCEPTED()]);
    const { id } = await startCampaign(t, admin, tpl);
    const claim = (await t.mutation(internal.campaigns.claimOne, { campaignId: id }))!;
    const prep = await t.mutation(internal.whatsapp.send.prepare, {
      to: claim.phone,
      content: { type: "template", templateId: tpl, greetingName: "س" },
      sentByEmail: ADMIN,
      campaignId: id,
      recipientId: claim.recipientId,
      attemptId: claim.attemptId,
    });
    // Meanwhile another live campaign with the same template reached this phone.
    await t.run(async (ctx) => {
      const other = await ctx.db.insert("campaigns", {
        templateId: tpl,
        templateName: "demo_tpl",
        audience: { kind: "all" },
        status: "done",
        counts: { total: 1, queued: 0, sending: 0, sent: 1, delivered: 0, read: 0, failed: 0, blocked: 0 },
        skippedAlreadySent: 0,
        createdBy: ADMIN,
        createdAt: 1,
        testMode: false,
      });
      await ctx.db.insert("campaignRecipients", { templateId: tpl, testCampaign: false, campaignId: other, contactId: g1, phone: claim.phone, renderedName: "س", status: "sent", waMessageId: "wamid.OTHER", queuedAt: 1, updatedAt: 1 });
    });
    const gate = await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: (prep as { messageId: Id<"messages"> }).messageId, to: claim.phone });
    expect(gate).toMatchObject({ ok: false, code: "duplicate" });
    expect(calls).toHaveLength(0);
  });

  it("test mode: only the test number, and the preview says so", async () => {
    const t = newT();
    await settingsRow(t, true);
    const { as: admin } = await signIn(t, ADMIN);
    const tpl = await approvedTemplate(t);
    await contact(t, 1);
    await contact(t, 42, { isTest: true });
    const p = await admin.query(api.campaigns.preview, { templateId: tpl, audience: { kind: "all" } });
    expect(p).toMatchObject({ count: 1, testModeLimited: true });
    expect(p.samples[0].phone).toBe(TEST_NUMBER);
  });
});

describe("stale claims", () => {
  it("an old claim whose message was handed to Meta becomes uncertain; one never dispatched becomes a definite not-sent", async () => {
    const t = newT();
    await settingsRow(t, false);
    const tpl = await approvedTemplate(t);
    const g1 = await contact(t, 1);
    const g2 = await contact(t, 2);
    const old = Date.now() - 20 * 60 * 1000;
    const ids = await t.run(async (ctx) => {
      const c = await ctx.db.insert("campaigns", {
        templateId: tpl,
        templateName: "demo_tpl",
        audience: { kind: "all" },
        status: "running",
        counts: { total: 2, queued: 0, sending: 2, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0 },
        skippedAlreadySent: 0,
        createdBy: ADMIN,
        createdAt: old,
        testMode: false,
      });
      const conv = await ctx.db.insert("conversations", { phone: "966500000001", lastMessageAt: old, lastPreview: "", unreadCount: 0 });
      const r1 = await ctx.db.insert("campaignRecipients", { templateId: tpl, testCampaign: false, campaignId: c, contactId: g1, phone: "966500000001", renderedName: "1", status: "sending", attemptId: "a1", attemptAt: old, queuedAt: old, updatedAt: old });
      const r2 = await ctx.db.insert("campaignRecipients", { templateId: tpl, testCampaign: false, campaignId: c, contactId: g2, phone: "966500000002", renderedName: "2", status: "sending", attemptId: "a2", attemptAt: old, queuedAt: old, updatedAt: old });
      const m1 = await ctx.db.insert("messages", { conversationId: conv, phone: "966500000001", direction: "out", kind: "template", body: "x", status: "dispatching", recipientId: r1, campaignId: c, attemptId: "a1", createdAt: old });
      const m2 = await ctx.db.insert("messages", { conversationId: conv, phone: "966500000002", direction: "out", kind: "template", body: "x", status: "queued", recipientId: r2, campaignId: c, attemptId: "a2", createdAt: old });
      await ctx.db.patch(r1, { messageId: m1 });
      await ctx.db.patch(r2, { messageId: m2 });
      return { c, r1, r2, m2 };
    });
    expect(await t.mutation(internal.campaigns.sweepStaleClaims, {})).toMatchObject({ uncertain: 1, notSent: 1 });
    const [r1, r2, m2] = await t.run(async (ctx) => [await ctx.db.get(ids.r1), await ctx.db.get(ids.r2), await ctx.db.get(ids.m2)]);
    expect(r1!.status).toBe("uncertain");
    expect(r2!.status).toBe("failed");
    expect(m2!.status).toBe("failed"); // can never be dispatched now
  });

  it("a fresh claim is left alone", async () => {
    const t = newT();
    await settingsRow(t, false);
    const tpl = await approvedTemplate(t);
    const g1 = await contact(t, 1);
    await t.run(async (ctx) => {
      const c = await ctx.db.insert("campaigns", {
        templateId: tpl,
        templateName: "demo_tpl",
        audience: { kind: "all" },
        status: "running",
        counts: { total: 1, queued: 0, sending: 1, sent: 0, delivered: 0, read: 0, failed: 0, blocked: 0 },
        skippedAlreadySent: 0,
        createdBy: ADMIN,
        createdAt: Date.now(),
        testMode: false,
      });
      await ctx.db.insert("campaignRecipients", { templateId: tpl, testCampaign: false, campaignId: c, contactId: g1, phone: "966500000001", renderedName: "1", status: "sending", attemptId: "a1", attemptAt: Date.now() - 60_000, queuedAt: 1, updatedAt: 1 });
    });
    expect(await t.mutation(internal.campaigns.sweepStaleClaims, {})).toMatchObject({ uncertain: 0, notSent: 0 });
  });
});
