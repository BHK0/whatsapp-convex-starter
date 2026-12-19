// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { buildCreatePayload, buildTemplateSendPayload, exampleContact, personalize, restoreBody, validateTemplate, type TemplateLike } from "../lib/templates";
import { contentHash, readComponents, sendBlockedReason, templateSendable } from "../lib/templateContent";
import { ADMIN, MEMBER, approvedTemplate, mockFetch, newT, setEnv, signIn, TEST_NUMBER } from "./harness.helper";

beforeEach(() => setEnv());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const order: TemplateLike = {
  name: "order_details", language: "en", metaCategory: "MARKETING", exampleName: "Ahmed", ttlSeconds: 43_200,
  bodyText: "Your reference is {{reference}}, {{1}}. Delivery on {{date}}.",
  buttons: [
    { text: "Order", type: "URL", url: "https://example.invalid/i/{{1}}", action: "none" },
    { text: "DETAILS", type: "FLOW", flowId: "999", flowScreen: "DETAILS", action: "none" },
  ],
};
const contact = { fields: { date: "Thursday", reference: "A-123", linkCode: "G-007" } };
const draft = { name: "order_details", language: "en", metaCategory: "MARKETING" as const, exampleName: "Ahmed", bodyText: "Hello {{1}}, welcome!", buttons: [] };

describe("contact variables, URL suffix and Flow buttons", () => {
  it("uses the same Arabic date example for review and test sends", () => {
    const template = { ...draft, language: "ar", exampleName: "سارة", bodyText: "مرحباً {{1}}، الموعد يوم {{date}}." };
    expect(buildCreatePayload(template)).toMatchObject({
      components: [{ type: "BODY", text: "مرحباً {{1}}، الموعد يوم {{2}}.", example: { body_text: [["سارة", "24 ديسمبر"]] } }],
    });
    expect(personalize(template, template.exampleName, exampleContact(template)).body).toBe("مرحباً سارة، الموعد يوم 24 ديسمبر.");
  });

  it("refuses unknown fields and never assigns a name to a new remote placeholder", () => {
    expect(restoreBody("Hello {{1}}!", "Hello!")).toBeNull();
    expect(restoreBody("Your {{1}} is ready.", "Reference {{reference}}.")).toBe("Your {{reference}} is ready.");
    const invalid = { ...draft, bodyText: "Hello {{missing}}!" };
    expect(validateTemplate(invalid)).not.toEqual([]);
    expect(() => buildTemplateSendPayload(invalid, TEST_NUMBER, "Sam")).toThrow();
    expect(personalize(order, "Sam", { fields: { ...contact.fields, linkCode: "$&" } }).urls)
      .toEqual(["https://example.invalid/i/$&"]);
  });

  it("sends exactly the body, URL and Flow token that match the preview", () => {
    expect(validateTemplate(order)).toEqual([]);
    const built = buildCreatePayload(order);
    expect(built).toMatchObject({ language: "en", message_send_ttl_seconds: 43_200, components: [
      { type: "BODY", text: "Your reference is {{1}}, {{2}}. Delivery on {{3}}.", example: { body_text: [["AB123", "Ahmed", "24 December"]] } },
      { type: "BUTTONS", buttons: [
        { type: "URL", example: ["https://example.invalid/i/example123"] },
        { type: "FLOW", flow_id: "999", navigate_screen: "DETAILS" },
      ] },
    ] });
    const preview = personalize(order, "Sam", contact);
    expect(preview.body).toBe("Your reference is A-123, Sam. Delivery on Thursday.");
    expect(preview.urls).toEqual(["https://example.invalid/i/G-007"]);
    expect(buildTemplateSendPayload(order, TEST_NUMBER, "Sam", undefined, { contact, flowToken: "test" })).toMatchObject({
      template: { components: [
        { type: "body", parameters: preview.values.map((text) => ({ type: "text", text })) },
        { sub_type: "url", index: "0", parameters: [{ text: "G-007" }] },
        { sub_type: "flow", index: "1", parameters: [{ type: "action", action: { flow_token: "test" } }] },
      ] },
    });
    expect(personalize(order, "Sam", null).missing).toHaveLength(3);
    expect(() => buildTemplateSendPayload(order, TEST_NUMBER, "Sam")).toThrow();
  });

  it("round-trips positional parameters on refresh and blocks unmapped parameters", async () => {
    const t = newT();
    const id = await approvedTemplate(t, order.name);
    await t.run(async (ctx) => ctx.db.patch(id, { language: order.language, bodyText: order.bodyText, buttons: order.buttons }));
    const refresh = (body: string) => {
      const read = readComponents(buildCreatePayload({ ...order, bodyText: body }).components);
      if (!read.ok) throw new Error("unreadable template");
      return t.mutation(internal.templates.applyMetaStatuses, { items: [{ name: order.name, language: order.language, status: "APPROVED", id: "45", read }] });
    };
    await refresh(order.bodyText);
    const row = (await t.run((ctx) => ctx.db.get(id)))!;
    expect(row.bodyText).toBe(order.bodyText);
    expect(sendBlockedReason(row)).toBeNull();
    await refresh(order.bodyText + " Unknown {{4}}.");
    expect(sendBlockedReason((await t.run((ctx) => ctx.db.get(id)))!)).toBe("buttons_unreadable");
  });

  it("rejects unsafe URL placeholders, invalid expiry and codes over 20 characters", () => {
    for (const url of ["https://{{1}}.invalid", "https://example.invalid/{{1}}/x", "https://example.invalid/{{2}}"]) {
      expect(validateTemplate({ ...order, buttons: [{ ...order.buttons[0], url }] }).length).toBeGreaterThan(0);
    }
    expect(validateTemplate({ ...order, ttlSeconds: 43199 })).not.toEqual([]);
    expect(validateTemplate({ ...order, metaCategory: "UTILITY", ttlSeconds: 30 })).toEqual([]);
    expect(validateTemplate({ ...order, metaCategory: "UTILITY", ttlSeconds: 43201 })).not.toEqual([]);
    for (const n of [20, 21]) {
      expect(validateTemplate({ ...order, buttons: [{ type: "COPY_CODE", text: "", action: "none", code: "X".repeat(n) }] })).toHaveLength(n - 20);
    }
  });
});

describe("template management", () => {
  it("publishes a supplied Flow only for an authorized administrator, then verifies publication", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const { as: member } = await signIn(t, MEMBER);
    const json = JSON.stringify({ screens: [{ id: "DETAILS" }] });
    const args = { name: "Order details", json, confirmed: true as const };
    const calls = mockFetch([
      { status: 200, json: { data: [] } },
      { status: 200, json: { id: "567" } },
      { status: 200, json: { status: "PUBLISHED" } },
    ]);
    await expect(member.action(api.templates.publishFlow, args)).rejects.toThrow();
    await expect(admin.action(api.templates.publishFlow, { ...args, json: "{}" })).rejects.toThrow();
    expect(calls).toHaveLength(0);
    expect(await admin.action(api.templates.publishFlow, args)).toBe("567");
    expect(calls).toHaveLength(3);
    expect(calls[1].body).toMatchObject({ publish: true, name: args.name, flow_json: json });
  });

  it("requires review of imported buttons and preserves the host's action identifiers", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const buttons = [{ text: "Details", action: "order.details" }, { text: "Support", action: "request.help" }];
    const row = { ...buildCreatePayload({ ...draft, buttons }), status: "APPROVED", id: "555" };
    mockFetch([{ status: 200, json: { data: [row] } }]);
    await admin.action(api.templates.importFromManager, {});
    const [tpl] = await admin.query(api.templates.list, {});
    const args = { templateId: tpl._id, revision: 1 };
    expect(tpl.sendBlocked.reason).toBe("buttons_changed");
    await expect(admin.mutation(api.templates.acknowledgeContentChange, { ...args, buttons: [...buttons].reverse() })).rejects.toThrow();
    await expect(admin.mutation(api.templates.acknowledgeContentChange, {
      ...args, buttons: buttons.map(b => ({ ...b, action: "same" })),
    })).rejects.toThrow();
    expect(templateSendable(await t.run(ctx => ctx.db.get(tpl._id)))).toBe(false);
    await admin.mutation(api.templates.acknowledgeContentChange, { ...args, buttons });
    const confirmed = await t.run(ctx => ctx.db.get(tpl._id));
    expect(templateSendable(confirmed)).toBe(true);
    expect(confirmed?.buttons).toEqual(buttons);
  });

  it("allows translations under a common name without duplicates in one language", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    await admin.mutation(api.templates.save, draft);
    await admin.mutation(api.templates.save, { ...draft, language: "ar" });
    await expect(admin.mutation(api.templates.save, draft)).rejects.toThrow();
    expect(await admin.query(api.templates.list, {})).toHaveLength(2);
  });

  it("imports compatible templates once and requires explicit administrator review", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const row = { ...buildCreatePayload(draft), status: "APPROVED", id: "786" };
    mockFetch([{ status: 200, json: { data: [
      row, { ...row, id: "999", name: "unsupported", components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Welcome" }] },
    ] } }]);
    expect(await admin.action(api.templates.importFromManager, {})).toEqual({ imported: 1, skipped: 1 });
    expect(await admin.action(api.templates.importFromManager, {})).toEqual({ imported: 0, skipped: 2 });
    const [tpl] = await admin.query(api.templates.list, {});
    expect(tpl.sendBlocked.reason).toBe("content_ack");
    await expect(admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl._id, revision: 0 })).rejects.toThrow();
    await admin.mutation(api.templates.acknowledgeContentChange, { templateId: tpl._id, revision: 1 });
    expect((await t.run((ctx) => ctx.db.get(tpl._id)))?.importReview).toBeUndefined();
    expect(templateSendable(await t.run((ctx) => ctx.db.get(tpl._id)))).toBe(true);
  });

  it("stages approved edits, blocks stale approvals, submits to the template ID and respects the edit limit", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const id = await approvedTemplate(t, draft.name);
    await t.run((ctx) => ctx.db.patch(id, { language: "en", metaTemplateId: "555" }));
    await expect(admin.mutation(api.templates.save, { ...draft, id, metaCategory: "UTILITY" })).rejects.toThrow();
    await admin.mutation(api.templates.save, { ...draft, id });
    await t.mutation(internal.templates.applyMetaStatuses, { items: [{ id: "555", name: draft.name, language: "en", status: "APPROVED", bodyText: "old" }] });
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ status: "draft", editFrom: "APPROVED", bodyText: draft.bodyText });
    const calls = mockFetch([{ status: 200, json: { success: true } }]);
    await admin.action(api.templates.submit, { id });
    expect(calls[0].url).toMatch(/\/555$/);
    expect(calls[0].body).not.toHaveProperty("category");
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ status: "PENDING" });
    await t.run((ctx) => ctx.db.patch(id, { status: "APPROVED" }));
    await expect(admin.mutation(api.templates.save, { ...draft, id })).rejects.toThrow(/24/);
    await t.run((ctx) => ctx.db.patch(id, { status: "PAUSED" }));
    await admin.mutation(api.templates.save, { ...draft, id });
  });

  it("caches carousel media IDs separately from reviewed images and sends all cards in order", async () => {
    const t = newT();
    const { as: admin } = await signIn(t, ADMIN);
    const cards = await t.run(async (ctx) => Promise.all(["A", "B"].map(async (text) => ({
      text, button: "View", url: "https://example.invalid/" + text,
      storageId: await ctx.storage.store(new Blob([text], { type: "image/jpeg" })),
    }))));
    const id = await admin.mutation(api.templates.save, { ...draft, cards });
    await t.run((ctx) => ctx.db.patch(id, { status: "APPROVED" }));
    const tpl = (await t.run((ctx) => ctx.db.get(id)))!;
    expect(readComponents(buildCreatePayload(tpl, { cardHandles: ["A", "B"] }).components)).toMatchObject({ ok: true, cards: [{ text: "A" }, { text: "B" }] });
    const calls = mockFetch([{ status: 200, json: { id: "77" } }, { status: 200, json: { id: "88" } }]);
    await t.action(internal.templates.ensureCardMedia, { id });
    await t.action(internal.templates.ensureCardMedia, { id });
    expect(calls).toHaveLength(2);
    const cached = (await t.run((ctx) => ctx.db.get(id)))!;
    expect(contentHash(cached)).toBe(contentHash(tpl));
    expect(buildTemplateSendPayload(cached, TEST_NUMBER, "Sam")).toMatchObject({
      template: { components: [
        { type: "body" }, { type: "carousel", cards: ["77", "88"].map((id, card_index) => ({
          card_index, components: [{ type: "header", parameters: [{ type: "image", image: { id } }] }],
        })) },
      ] },
    });
  });
});
