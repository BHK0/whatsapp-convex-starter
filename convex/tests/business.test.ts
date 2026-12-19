// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { ACCEPTED, ADMIN, approvedTemplate, contact, mockFetch, newT, settingsRow, setEnv, signIn, type T } from "./harness.helper";

const phone = "966500000001";
const bsuid = "SA.9876543210";
const metadata = { phone_number_id: "100000000000001" };
const audience = { kind: "all" } as const;
beforeEach(() => { vi.useFakeTimers(); setEnv(); mockFetch(["throw"]); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function change(t: T, value: object, field = "messages") {
  const body = JSON.stringify({ entry: [{ id: "200000000000002", changes: [{field, value:{ metadata, ...value }}] }] });
  return t.mutation(internal.whatsapp.webhook.ingest, { body });
}
async function setup() {
  const t = newT();
  await settingsRow(t, false);
  const { as: admin } = await signIn(t, ADMIN);
  const contactId = await contact(t, 1);
  const templateId = await approvedTemplate(t);
  const args = { templateId, audience };
  const preview = () => admin.query(api.campaigns.preview, args);
  const start = async () => admin.mutation(api.campaigns.start, { ...args, previewToken: (await preview()).previewToken });
  return { t, admin, contactId, templateId, preview, start };
}
const preference = (t: T, value: string, timestamp: number, ids: object = { wa_id: phone }) => change(t,
  { user_preferences: [{category:"marketing_messages", value, timestamp, ...ids}] }, "user_preferences");
const inbound = (id: string, extra: object) => ({ id, type: "text", text: {body:"مرحبا"}, timestamp:Date.now(), ...extra });

describe("business messaging identities and preferences", () => {
  it("replies to an anonymous sender with recipient alone, never via digits from the ID and never in test mode", async () => {
    const { t, admin } = await setup();
    const calls = mockFetch([ACCEPTED()]);
    await change(t, {messages:[inbound("in", { from_user_id: bsuid })]});
    const conversationId = (await t.run(ctx => ctx.db.query("conversations").first()))!._id;
    await admin.action(api.inbox.sendText, { conversationId, text:"أهلاً" });
    expect(calls[0].url).toMatch(/\/messages$/);
    expect(calls[0].body).toMatchObject({ recipient:bsuid });
    expect(calls[0].body).not.toHaveProperty("to");
    await settingsRow(t, true);
    expect((await admin.action(api.inbox.sendText, { conversationId, text:"لا" })).status).toBe("blocked");
    expect(calls).toHaveLength(1);
  });

  it("keeps duplicate protection and button history when a hidden contact shares a number", async () => {
    const { t, admin, contactId, templateId, preview } = await setup();
    const calls = mockFetch([ACCEPTED("before")]);
    await change(t, { messages: [inbound("hidden", { from_user_id: bsuid })] });
    const conversations = () => admin.query(api.inbox.conversations, {paginationOpts:{cursor:null,numItems:5}});
    const [conversation] = (await conversations()).page;
    await admin.action(api.inbox.sendTemplate, { conversationId: conversation._id, templateId });
    expect(calls[0].body).toMatchObject({ recipient: bsuid });
    await change(t, { messages: [inbound("visible", { from: phone, from_user_id: bsuid })] });
    expect((await preview()).count).toBe(0);
    await change(t, { messages: [inbound("button", {
      from_user_id: bsuid, type: "button", button: { payload: "details" }, context: { id: "before" },
    })] });
    const reply = await t.run(ctx => ctx.db.query("messages").withIndex("by_waMessageId", q => q.eq("waMessageId", "button")).unique());
    expect(reply).toMatchObject({ contactId, buttonPayload: "details", conversationId: conversation._id });
    expect((await conversations()).page).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("joins IDs from status webhooks, follows number rotation and associates a reply without opening a window from system events", async () => {
    const { t, admin, contactId, start } = await setup();
    const calls = mockFetch([ACCEPTED("out"), ACCEPTED("next")]);
    await t.action(internal.campaigns.work, {campaignId:await start()});
    await change(t, { statuses:[{id:"out",status:"sent",recipient_user_id:bsuid}] });
    const replacement = "SA.XYZ123";
    await change(t,{messages:[{ type:"system", system:{type:"user_changed_user_id", user_id:replacement,previous_user_id:bsuid} }]});
    expect((await t.run(ctx => ctx.db.query("conversations").first()))?.lastInboundAt).toBeUndefined();
    await change(t,{messages:[inbound("reply", {from_user_id:replacement, type:"button",button:{payload:"details"},context:{id:"out"}})]});
    expect(await t.run(ctx => ctx.db.query("messages").withIndex("by_waMessageId", q => q.eq("waMessageId","reply")).unique())).toMatchObject({contactId: contactId, buttonPayload:"details"});
    const {page: [c]} = await admin.query(api.inbox.conversations, {paginationOpts:{cursor:null,numItems:2}});
    await admin.action(api.inbox.sendText, { conversationId:c._id, text:"شكراً" });
    expect(calls[1].body).toMatchObject({ recipient:replacement });
    expect(calls[1].body).not.toHaveProperty("to");
  });

  it("applies the latest preference to both identifiers, scopes it to marketing, and checks the gate after a late stop", async () => {
    const { t, admin, templateId, preview } = await setup();
    const calls = mockFetch([ACCEPTED()]);
    await preference(t, "stop", 100, {user_id:bsuid});
    await change(t, {messages:[inbound("in", {from:phone, from_user_id:bsuid})]});
    await preference(t, "resume", 99);
    expect(await preview()).toMatchObject({count:0,stopped:1});
    const conversationId = (await t.run(ctx => ctx.db.query("conversations").first()))!._id;
    const res = await admin.action(api.inbox.sendTemplate, {conversationId, templateId, confirmDuplicate:true});
    expect(res.errorCode).toBe("marketing_stopped");
    await preference(t, "resume", 101, {user_id:bsuid});
    expect((await preview()).count).toBe(1);
    const prep = await t.mutation(internal.whatsapp.send.prepare,{ to:phone, sentByEmail:ADMIN, content:{type:"template",templateId,greetingName:"مستلم"} });
    if (!prep.ok) throw new Error("unexpected prepare refusal");
    await preference(t, "stop", 102);
    expect(await t.mutation(internal.whatsapp.send.beginDispatch,{messageId:prep.messageId,to:phone})).toMatchObject({ok:false,code:"marketing_stopped"});
    expect(calls).toHaveLength(0);
    await t.run(ctx => ctx.db.patch(templateId, {metaCategory:"UTILITY"}));
    expect((await preview()).count).toBe(1);
    await admin.action(api.inbox.sendTemplate, {conversationId, templateId});
    expect(calls[0].url).toMatch(/\/messages$/);
    expect(calls[0].body).not.toHaveProperty("product_policy");
  });

  it("holds paced messages out of sent totals, while preventing duplicates", async () => {
    const { t, admin, preview, start } = await setup();
    const calls = mockFetch([{ status:200, json:{ messages:[{ id:"held", message_status:"held_for_quality_assessment" }] } }]);
    const id = await start();
    await t.action(internal.campaigns.work, { campaignId:id });
    expect(calls[0].url).toMatch(/\/marketing_messages$/);
    expect(calls[0].body).toMatchObject({product_policy:"CLOUD_API_FALLBACK"});
    const counts = async () => (await admin.query(api.campaigns.get,{id}))!.counts;
    expect(await counts()).toMatchObject({held:1,sent:0});
    expect((await preview()).count).toBe(0);
    await change(t,{statuses:[{id:"held",status:"sent"}]});
    expect(await counts()).toMatchObject({held:0,sent:1});
  });

  it("applies an early delivery to a pending marketing send and never silently drops its TTL", async () => {
    const { t, admin, templateId, start } = await setup();
    await t.run(ctx => ctx.db.patch(templateId, {ttlSeconds:43200}));
    const calls = mockFetch([ACCEPTED("raced")]);
    const id = await start();
    await change(t,{statuses:[{id:"raced",status:"delivered",recipient_id:phone}]});
    await t.action(internal.campaigns.work,{campaignId:id});
    expect(calls[0].body).toMatchObject({product_policy:"STRICT"});
    expect((await admin.query(api.campaigns.get,{id}))!.counts).toMatchObject({accepted:0,sent:0,delivered:1});
  });

  it("shows every personalised preview, skips missing values and blocks changes to a reviewed link", async () => {
    const { t, templateId, start, preview, contactId } = await setup();
    const calls = mockFetch([ACCEPTED()]);
    await t.run(ctx => ctx.db.patch(templateId, {bodyText:"جدول {{reference}}", buttons:[{type:"URL",action:"none",text:"عرض",url:"https://example.org/{{1}}"}]}));
    for (let n=1;n<=5;n++) {
      const fields = { reference:String(n), linkCode:"code"+n };
      if(n===1) await t.run(ctx => ctx.db.patch(contactId,{fields}));
      else await contact(t,n,{fields});
    }
    await contact(t,6);
    const p=await preview();
    expect(p.incomplete).toHaveLength(1);
    expect(p.samples).toHaveLength(5);
    expect(p.samples.find(x => x.phone===phone)).toMatchObject({body:"جدول 1",urls:["https://example.org/code1"]});
    const campaignId=await start();
    await t.run(ctx => ctx.db.patch(contactId,{fields:{reference:"1",linkCode:"different"}}));
    await t.action(internal.campaigns.work,{campaignId});
    expect(calls.some(c => (c.body as {to:string}).to===phone)).toBe(false);
    expect(calls).toHaveLength(4);
  });

  it("binds a completed Flow to the actual outgoing form and stores answers, ignoring unrelated tokens and duplicates", async () => {
    const { t, admin } = await setup();
    mockFetch([ACCEPTED("form")]);
    await change(t, {messages:[inbound("start",{from:phone})]});
    const conversationId=(await t.run(ctx => ctx.db.query("conversations").first()))!._id;
    const form=await admin.action(api.inbox.sendChat,{conversationId,chat:{kind:"flow",flowId:"123",screen:"START",label:"الرد",text:"نموذج"}});
    const reply = (id:string,token:string) => change(t,{messages:[inbound(id,{type:"interactive",from:phone,context:{id:"form"},
      interactive:{nfm_reply:{response_json:JSON.stringify({color:"red",quantity:2,flow_token:token})}}})]});
    await reply("invalid","unknown");
    const answer = (waId: string) => t.run(ctx => ctx.db.query("messages").withIndex("by_waMessageId", q => q.eq("waMessageId", waId)).unique());
    expect((await answer("invalid"))?.flowSource).toBeUndefined();
    await reply("good",form.messageId!);
    await reply("good",form.messageId!);
    const g = (await answer("good"))!;
    expect(g.flowSource).toBe(form.messageId);
    expect(JSON.parse(g.flowAnswers!)).toEqual({color:"red",quantity:2});
    const all=await admin.query(api.inbox.messages,{conversationId});
    expect(all.filter(m=>m.body.includes("quantity"))).toHaveLength(2);
  });
});
