// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { contentHash } from "../lib/templateContent";
import { ACCEPTED, ADMIN, MEMBER, TEST_NUMBER, approvedTemplate, mockFetch, newT, setEnv, settingsRow, signIn } from "./harness.helper";

beforeEach(() => { vi.useFakeTimers(); setEnv(); mockFetch(["throw"]); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("fails closed without a verified, allowlisted identity and restricts administrative operations", async () => {
  const t = newT();
  await expect(t.query(api.contacts.list, {})).rejects.toThrow();
  for (const [email, emailVerified] of [[ADMIN, false], ["other@example.invalid", true]] as const) {
    const client = t.withIdentity({ email, emailVerified });
    await expect(client.query(api.contacts.list, {})).rejects.toThrow();
  }
  const { as: member } = await signIn(t, MEMBER);
  expect(await member.query(api.settings.get, {})).toMatchObject({ testMode: true, testRecipients: [] });
  await expect(member.mutation(api.contacts.upsert, { phone: TEST_NUMBER, name: "Mia" })).rejects.toThrow();
  await expect(member.mutation(api.settings.setTestMode, { on: false, confirmPhrase: "إيقاف وضع التجربة" })).rejects.toThrow();
  const { as: admin } = await signIn(t, ADMIN);
  await expect(admin.mutation(api.settings.setTestMode, { on: false })).rejects.toThrow();
  await admin.mutation(api.settings.setTestRecipients, { phones: ["+44 7700 900123", "00447700900123"] });
  expect((await admin.query(api.settings.get, {})).testRecipients.map(x => x.phone)).toEqual([TEST_NUMBER, "447700900123"]);
});

it("prevents a stale settings sheet from restoring a test recipient another admin removed", async () => {
  const t = newT();
  const { as: admin } = await signIn(t, ADMIN);
  const { as: member } = await signIn(t, MEMBER);
  const secondary = "12025550123";
  await admin.mutation(api.settings.setTestRecipients, { phones: [secondary], previous: [TEST_NUMBER] });
  const before = await admin.query(api.settings.get, {});
  const previous = before.testRecipients.map(r => r.phone);
  expect(previous).toEqual([TEST_NUMBER, secondary]);
  await expect(member.mutation(api.settings.setTestRecipients, { phones: [] })).rejects.toThrow();
  await admin.mutation(api.settings.setTestRecipients, { phones: [], previous });
  await expect(admin.mutation(api.settings.setTestRecipients, { phones: [secondary], previous })).rejects.toThrow();
  expect((await admin.query(api.settings.get, {})).testRecipients).toEqual([{ phone: TEST_NUMBER }]);
  expect(await admin.mutation(api.settings.setTestMode, { on: false, confirmPhrase: before.testModeOffPhrase }))
    .toMatchObject({ testMode: false });
  expect(await admin.mutation(api.settings.setTestMode, { on: true }))
    .toMatchObject({ testMode: true, pausedCampaigns: 0, cancelledMessages: 0, inFlight: 0 });
});

it("upserts by international phone and links an existing conversation without opening a service window", async () => {
  const t = newT();
  const { as: admin } = await signIn(t, ADMIN);
  const phone = "12025550123";
  const existing = await t.run(ctx => ctx.db.insert("conversations", { phone, lastMessageAt: 1, lastPreview: "", unreadCount: 0 }));
  const id = await admin.mutation(api.contacts.upsert, { name: "Mia", phone: "+١ (٢٠٢) ٥٥٥-٠١٢٣", fields: { reference: "X1" } });
  expect(await admin.mutation(api.contacts.upsert, { name: "Mina", phone })).toBe(id);
  expect(await admin.query(api.contacts.list, {})).toMatchObject([{ phone, name: "Mina", fields: { reference: "X1" } }]);
  expect(await admin.mutation(api.contacts.open, {contactId: id})).toBe(existing);
  expect(await t.run(ctx => ctx.db.get(existing))).toMatchObject({ contactId: id });
  expect((await t.run(ctx => ctx.db.get(existing)))?.lastInboundAt).toBeUndefined();
  await expect(admin.mutation(api.contacts.upsert, { name: "Test", phone: "bsuid:SA.123456789" })).rejects.toThrow();
});

it("rechecks access when a manual sender loses permission after prepare", async () => {
  const t = newT();
  const { as: admin } = await signIn(t, ADMIN);
  const contactId = await admin.mutation(api.contacts.upsert, {name:"Mina",phone:TEST_NUMBER});
  const conversationId = await admin.mutation(api.contacts.open, {contactId});
  const templateId = await approvedTemplate(t);
  const prep = await t.mutation(internal.whatsapp.send.prepare, {
    conversationId, actorUserId: MEMBER, sentByEmail: MEMBER, to: TEST_NUMBER,
    content: {type:"template",templateId,greetingName:"Mina"},
  });
  if (!prep.ok) throw new Error("prepare failed");
  vi.stubEnv("WHATSAPP_MEMBERS", "");
  expect(await t.mutation(internal.whatsapp.send.beginDispatch, {messageId:prep.messageId,to:TEST_NUMBER}))
    .toMatchObject({ok:false, code:"sender_not_allowed"});
});

it("uses Cloud API by default and never drops a required marketing TTL", async () => {
  const t = newT();
  const { as: admin } = await signIn(t, ADMIN);
  const calls = mockFetch([ACCEPTED()]);
  vi.stubEnv("WHATSAPP_MARKETING_API", "");
  const templateId = await approvedTemplate(t);
  const args = { templateId, sampleName: "Mina" };
  await admin.action(api.campaigns.testSend, args);
  expect(calls[0].url).toMatch(/\/messages$/);
  expect(calls[0].body).not.toHaveProperty("product_policy");
  await t.run(ctx => ctx.db.patch(templateId, { ttlSeconds: 43200 }));
  expect(await admin.action(api.campaigns.testSend, args)).toMatchObject({ status: "blocked", errorCode: "marketing_ttl" });
  expect(calls).toHaveLength(1);
});

it("matches a marketing refusal that arrives before the API response and preserves its pricing", async () => {
  const t = newT();
  await settingsRow(t, false);
  const templateId = await approvedTemplate(t);
  const body = JSON.stringify({entry:[{ id:"200000000000002", changes:[{field:"messages",value:{
    metadata:{phone_number_id:"100000000000001"},
    statuses:[{id:"wamid.early", status:"failed", recipient_user_id:"SA.HIDDEN123", errors:[{code:131050}],
      pricing:{ category:"marketing",billable:false }}],
  }}]}]});
  await t.mutation(internal.whatsapp.webhook.ingest, {body});
  mockFetch([ACCEPTED("wamid.early")]);
  const res = await t.action(internal.whatsapp.send.send, {to:TEST_NUMBER, sentByEmail: ADMIN,
    content: {type:"template", templateId, greetingName:"Mina"}});
  expect(await t.run(ctx => ctx.db.get(res.messageId!))).toMatchObject({status:"failed",errorCode:"131050",pricingCategory:"marketing",billable:false});
  const state = await t.run(ctx => ctx.db.query("whatsappIdentities").withIndex("by_key",q=>q.eq("key",TEST_NUMBER)).unique());
  expect(state?.stopped).toBe(true);
});

it("retains complete signed bodies for recovery up to the HTTP ingress limit", async () => {
  const t = newT();
  const body = JSON.stringify({entry:[],padding:"x".repeat(920000)});
  await t.mutation(internal.whatsapp.webhook.recordFailure, {body,error:"transient"});
  const row = await t.run(ctx => ctx.db.query("webhookFailures").unique());
  expect(row?.body.length).toBe(body.length);
  expect(await t.mutation(internal.whatsapp.webhook.reprocessFailure, {id:row!._id})).toMatchObject({ok:true});
});

it("preserves category and quality events that are newer than a refresh and invalidates reviewed content", async () => {
  const t = newT();
  const templateId = await approvedTemplate(t);
  const previous = (await t.run(ctx => ctx.db.get(templateId)))!;
  expect(contentHash(previous)).not.toBe(contentHash({...previous,metaCategory:"UTILITY"}));
  await t.run(ctx => ctx.db.patch(templateId, { categoryEventAt: 1500, qualityUpdatedAt:1500, qualityScore:"RED" }));
  await t.mutation(internal.templates.applyMetaStatuses, {startedAt:1000,items:[
    {id:"12",name:"demo_tpl",language:"ar",status:"APPROVED",category:"UTILITY",qualityScore:"GREEN"},
  ]});
  expect(await t.run(ctx => ctx.db.get(templateId))).toMatchObject({metaCategory:"MARKETING",qualityScore:"RED"});
});

it("draft changes never delete a file that may be shared with chat or the host", async () => {
  const t = newT();
  const { as: admin } = await signIn(t, ADMIN);
  const storageId = await t.run(ctx => ctx.storage.store(new Blob(["mock"], {type:"image/png"})));
  const draft = {name:"item_ready",language:"en",metaCategory:"UTILITY" as const,exampleName:"Mina",bodyText:"Your order is ready.",buttons:[]};
  const header = {format:"IMAGE" as const,storageId};
  const id = await admin.mutation(api.templates.save, {...draft,header});
  await admin.mutation(api.templates.save, {...draft,id});
  expect(await t.run(ctx => ctx.storage.getUrl(storageId))).toBeTruthy();
  await admin.mutation(api.templates.save, {...draft,id,header});
  await admin.mutation(api.templates.remove, {id});
  expect(await t.run(ctx => ctx.storage.getUrl(storageId))).toBeTruthy();
});
