// @vitest-environment edge-runtime
// Behavioural tests: webhook ingest (dedupe, ordering, scope), HTTP endpoint.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "../_generated/api";
import { computeSignature } from "../lib/signature";
import { applyWebhook } from "../whatsapp/webhook";
import { approvedTemplate, newT, settingsRow, setEnv } from "./harness.helper";

const WABA = "200000000000002";
const PHONE_ID = "100000000000001";
const SECRET = "made-up-app-secret-for-tests";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv({ META_APP_SECRET: SECRET, WHATSAPP_WEBHOOK_VERIFY_TOKEN: "made-up-verify-token" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const messages = (value: Record<string, unknown>, entryId = WABA) => ({
  object: "whatsapp_business_account",
  entry: [{ id: entryId, changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550000000", phone_number_id: PHONE_ID }, ...value } }] }],
});
const field = (name: string, value: Record<string, unknown>, time: number) => ({
  object: "whatsapp_business_account",
  entry: [{ id: WABA, time, changes: [{ field: name, value }] }],
});

describe("ingest", () => {
  it("a repeated status event is counted, not appended or re-applied", async () => {
    const t = newT();
    await settingsRow(t, true);
    const body = JSON.stringify(messages({ statuses: [{ id: "wamid.Z", status: "delivered", timestamp: "1750000000", recipient_id: "966500000001" }] }));
    await t.mutation(internal.whatsapp.webhook.ingest, { body });
    await t.mutation(internal.whatsapp.webhook.ingest, { body });
    const events = await t.run(async (ctx) => ctx.db.query("messageEvents").collect());
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ repeats: 1, matched: false });
  });

  it("an older template status never overwrites a newer one (still kept in history)", async () => {
    const t = newT();
    await settingsRow(t, true);
    const tpl = await approvedTemplate(t);
    await t.run(async (ctx) => ctx.db.patch(tpl, { metaTemplateId: "777" }));
    const ev = (event: string, time: number) =>
      JSON.stringify(field("message_template_status_update", { event, message_template_id: 777, message_template_name: "demo_tpl", message_template_language: "ar", reason: "NONE" }, time));
    await t.mutation(internal.whatsapp.webhook.ingest, { body: ev("PAUSED", 1_750_000_200) });
    await t.mutation(internal.whatsapp.webhook.ingest, { body: ev("APPROVED", 1_750_000_100) }); // older
    const row = await t.run(async (ctx) => ctx.db.get(tpl));
    expect(row).toMatchObject({ status: "PAUSED", metaStatusRaw: "PAUSED" });
    const history = await t.run(async (ctx) => ctx.db.query("accountEvents").collect());
    expect(history).toHaveLength(2);
    // the same event twice: one history row with repeats
    await t.mutation(internal.whatsapp.webhook.ingest, { body: ev("PAUSED", 1_750_000_200) });
    expect(await t.run(async (ctx) => ctx.db.query("accountEvents").collect())).toHaveLength(2);
  });

  it("drops messages addressed to another WABA, and phone-scoped fields for another number", async () => {
    const t = newT();
    await t.run(ctx => ctx.db.insert("metaPhone", { checkedAt: 1, displayPhoneNumber: "15550000000" }));
    const r1 = await t.mutation(internal.whatsapp.webhook.ingest, {
      body: JSON.stringify(messages({ messages: [{ from: "966500000001", id: "wamid.IN", timestamp: "1750000000", type: "text", text: { body: "x" } }] }, "999")),
    });
    expect(r1).toMatchObject({ messages: 0, ignored: 1 });
    const r2 = await t.mutation(internal.whatsapp.webhook.ingest, {
      body: JSON.stringify(field("phone_number_name_update", { display_phone_number: "15559999999", decision: "APPROVED" }, 1_750_000_000)),
    });
    expect(r2).toMatchObject({ accountEvents: 0, ignored: 1 });
    const r3 = await t.mutation(internal.whatsapp.webhook.ingest, {
      body: JSON.stringify(field("phone_number_name_update", { display_phone_number: "15550000000", decision: "APPROVED" }, 1_750_000_000)),
    });
    expect(r3).toMatchObject({ accountEvents: 1, ignored: 0 });
  });

  it("button clicks are stored without automatic outbound traffic by default", async () => {
    const t = newT();

    const press = (id: string, payload: string) =>
      messages({ messages: [{ from: "966500000001", id, timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { payload, text: "x" } }] });
    await t.run(async (ctx) => applyWebhook(ctx, press("wamid.P1", "more"), { noSend: true }));
    let scheduled = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled).toHaveLength(0);
    await t.run(async (ctx) => applyWebhook(ctx, press("wamid.P2", "close")));
    scheduled = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.filter((f) => f.name.includes("send"))).toHaveLength(0);
  });
});

describe("HTTP endpoint", () => {
  it("verifies GET token, rejects bad signatures and oversized bodies, stores unparseable signed bodies", async () => {
    const t = newT();
    await settingsRow(t, true);
    expect((await t.fetch("/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=7", { method: "GET" })).status).toBe(403);
    const ok = await t.fetch("/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=made-up-verify-token&hub.challenge=7", { method: "GET" });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("7");

    const body = JSON.stringify(messages({}));
    expect((await t.fetch("/whatsapp/webhook", { method: "POST", body, headers: { "x-hub-signature-256": "sha256=" + "0".repeat(64) } })).status).toBe(401);
    const big = "x".repeat(1_000_001);
    expect((await t.fetch("/whatsapp/webhook", { method: "POST", body: big, headers: { "x-hub-signature-256": await computeSignature(new TextEncoder().encode(big), SECRET) } })).status).toBe(413);

    const good = await t.fetch("/whatsapp/webhook", { method: "POST", body, headers: { "x-hub-signature-256": await computeSignature(new TextEncoder().encode(body), SECRET) } });
    expect(good.status).toBe(200);
    const junk = "{not json";
    const r = await t.fetch("/whatsapp/webhook", { method: "POST", body: junk, headers: { "x-hub-signature-256": await computeSignature(new TextEncoder().encode(junk), SECRET) } });
    expect(r.status).toBe(200);
    const failures = await t.run(async (ctx) => ctx.db.query("webhookFailures").collect());
    expect(failures).toHaveLength(1);
    expect(failures[0].body).toBe(junk);
  });
});
