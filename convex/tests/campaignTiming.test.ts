// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { ACCEPTED, ADMIN, MEMBER, TEST_NUMBER, approvedTemplate, contact, mockFetch, newT, settingsRow, setEnv, signIn } from "./harness.helper";
import { setBlock, setPreference } from "../lib/identity";
import { dailyMetrics, portfolioLimit, previousPeriod } from "../lib/templateMetrics";

beforeEach(() => {
  vi.useFakeTimers();
  setEnv();
  mockFetch(["throw"]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("compares only fully reported prior days, excluding today and keeping a real zero", () => {
  const day = 86400000;
  const rows = [0,1,2,3,4,5,6].map(i => ({
    product: "CLOUD_API" as const, date: i * day, clicks: [], delivered: i === 3 ? 20 : 10,
    read: i === 6 ? 10 : i === 3 ? 8 : 0,
  }));
  expect(previousPeriod(rows, 6.5 * day)).toEqual({readRate: 20, readBenchmark: 0});
  expect(previousPeriod(rows.slice(1), 6.5 * day)).toBeUndefined();
  expect(previousPeriod([{ ...rows[0], read: undefined }, ...rows.slice(1)], 6.5 * day)).toBeUndefined();
});

async function fixture() {
  const t = newT();
  await settingsRow(t, false);
  const { as: admin } = await signIn(t, ADMIN);
  const templateId = await approvedTemplate(t);
  const selected = await contact(t, 1);
  await contact(t, 2, { isTest: true });
  await contact(t, 3);
  const plan = {
    templateId,
    audience: { kind: "selected" as const, contactIds: [selected] },
    scheduledAt: Date.now() + 120000,
    expiresAt: Date.now() + 240000,
  };
  const preview = await admin.query(api.campaigns.preview, plan);
  expect(preview.count).toBe(1);
  const reviewed = { ...plan, previewToken: preview.previewToken };
  const start = () => admin.mutation(api.campaigns.start, reviewed);
  return { t, admin, selected, plan, reviewed, start };
}

describe("reviewed campaign schedule", () => {
  it("binds the dates to the preview and guards the deadline", async () => {
    const { admin, reviewed, plan } = await fixture();
    await expect(admin.mutation(api.campaigns.start, { ...reviewed, scheduledAt: undefined })).rejects.toThrow(/المعاينة/);
    await expect(admin.query(api.campaigns.preview, { ...plan, expiresAt: plan.scheduledAt })).rejects.toThrow(/المهلة/);
    await expect(admin.query(api.campaigns.preview, { ...plan, scheduledAt: Date.now() })).rejects.toThrow(/المستقبل/);
  });

  it("never starts early (even after resume) and skips a contact switched to test-only before dispatch", async () => {
    const { t, admin, plan, selected, start } = await fixture();
    const campaignId = await start();
    const calls = mockFetch([ACCEPTED()]);
    await admin.mutation(api.campaigns.pause, { campaignId });
    await admin.mutation(api.campaigns.resume, { campaignId });
    await t.mutation(internal.campaigns.launch, { campaignId });
    expect(await t.mutation(internal.campaigns.claimOne, { campaignId })).toBeNull();
    expect((await t.run(ctx => ctx.db.get(campaignId)))?.status).toBe("queued");
    vi.setSystemTime(plan.scheduledAt);
    await t.mutation(internal.campaigns.launch, { campaignId });
    await t.run(ctx => ctx.db.patch(selected, { isTest: true }));
    await t.action(internal.campaigns.work, { campaignId });
    expect(calls).toHaveLength(0);
    const row = await t.run(ctx => ctx.db.query("campaignRecipients").first());
    expect(row).toMatchObject({ status: "blocked", errorCode: "audience_changed" });
  });

  it("launches a valid campaign once at the scheduled time", async () => {
    const { t, start, plan } = await fixture();
    const campaignId = await start();
    const calls = mockFetch([ACCEPTED()]);
    vi.setSystemTime(plan.scheduledAt);
    await t.mutation(internal.campaigns.launch, { campaignId });
    await t.mutation(internal.campaigns.launch, { campaignId });
    await t.action(internal.campaigns.work, { campaignId });
    await t.action(internal.campaigns.work, { campaignId });
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ to: "966500000001" });
  });

  it("stops a scheduled start when its author loses permission or test mode changes", async () => {
    for (const reason of ["admin", "test"]) {
      setEnv();
      const { t, plan, start } = await fixture();
      const campaignId = await start();
      if (reason === "admin") vi.stubEnv("WHATSAPP_ADMINS", "new-admin@example.invalid");
      else await settingsRow(t, true);
      vi.setSystemTime(plan.scheduledAt);
      await t.mutation(internal.campaigns.launch, { campaignId });
      expect((await t.run(ctx => ctx.db.get(campaignId)))?.status).toBe("paused");
    }
  });

  it("expires a paused campaign, releases reservations and refuses retry", async () => {
    const { t, admin, plan, start } = await fixture();
    const campaignId = await start();
    await admin.mutation(api.campaigns.pause, { campaignId });
    vi.setSystemTime(plan.expiresAt);
    await t.mutation(internal.campaigns.expire, { campaignId });
    await t.mutation(internal.campaigns.launch, { campaignId });
    expect(await admin.query(api.campaigns.get, { id: campaignId })).toMatchObject({
      status: "done", endReason: "expired", counts: { queued: 0, blocked: 1 },
    });
    await expect(admin.mutation(api.campaigns.retryFailed, { campaignId })).rejects.toThrow(/مهلة/);
    expect((await admin.query(api.campaigns.preview, { audience: plan.audience, templateId: plan.templateId })).count).toBe(1);
  });

  it("cancellation releases claimed recipients and blocks the late worker", async () => {
    const { t, admin, plan, start } = await fixture();
    const campaignId = await start();
    vi.setSystemTime(plan.scheduledAt);
    await t.mutation(internal.campaigns.launch, { campaignId });
    const claim = (await t.mutation(internal.campaigns.claimOne, { campaignId }))!;
    expect(claim).toBeTruthy();
    const prepared = await t.mutation(internal.whatsapp.send.prepare, {
      campaignId, to: claim.phone, recipientId: claim.recipientId, attemptId: claim.attemptId,
      sentByEmail: ADMIN, content: { type: "template", templateId: plan.templateId, greetingName: claim.greetingName },
    });
    if (!prepared.ok) throw Error("prepare failed");
    await admin.mutation(api.campaigns.cancel, { campaignId });
    expect((await t.mutation(internal.whatsapp.send.beginDispatch, { messageId: prepared.messageId, to: claim.phone })).ok).toBe(false);
    expect(await admin.query(api.campaigns.get, { id: campaignId })).toMatchObject({
      status: "done", endReason: "cancelled", counts: { queued: 0, blocked: 1 },
    });
  });
});

describe("contact audiences and safe retries", () => {
  it("rejects inconsistent or empty audiences and unauthorized callers", async () => {
    const { t, admin, plan, reviewed } = await fixture();
    const { as: member } = await signIn(t, MEMBER);
    await expect(member.query(api.campaigns.preview, plan)).rejects.toThrow();
    await expect(member.mutation(api.campaigns.start, reviewed)).rejects.toThrow();
    await expect(t.mutation(api.campaigns.start, reviewed)).rejects.toThrow();
    await expect(admin.query(api.campaigns.preview, { ...plan, audience: { kind: "selected" } })).rejects.toThrow();
    await expect(admin.query(api.campaigns.preview, { ...plan, audience: { ...plan.audience, kind: "all" } })).rejects.toThrow();
    await expect(admin.query(api.campaigns.preview, { ...plan, audience: { kind: "test" } })).rejects.toThrow();
  });

  it("deduplicates a custom segment, reserves its contacts, and refuses stale previews", async () => {
    const { t, admin, plan, selected, start } = await fixture();
    const duplicate = { ...plan, audience: { ...plan.audience, contactIds: [selected, selected] } };
    expect(await admin.query(api.campaigns.preview, duplicate)).toMatchObject({ count: 1 });
    const all = { templateId: plan.templateId, audience: { kind: "all" as const } };
    expect(await admin.query(api.campaigns.preview, all)).toMatchObject({ count: 2 });
    const campaignId = await start();
    expect(await admin.query(api.campaigns.preview, all)).toMatchObject({ count: 1, alreadySent: 1 });
    await expect(start()).rejects.toThrow(/المعاينة/);
    await admin.mutation(api.campaigns.cancel, { campaignId });
    expect(await admin.query(api.campaigns.preview, all)).toMatchObject({ count: 2, alreadySent: 0 });
    await t.run(ctx => ctx.db.patch(selected, { greetingName: "Another name" }));
    await expect(start()).rejects.toThrow(/المعاينة/);
  });

  it("limits a test campaign to configured test numbers and leaves live reservations untouched", async () => {
    const { t, admin, plan } = await fixture();
    await contact(t, 42, { phone: TEST_NUMBER, isTest: true });
    await settingsRow(t, true);
    const test = { templateId: plan.templateId, audience: { kind: "test" as const } };
    const preview = await admin.query(api.campaigns.preview, test);
    expect(preview).toMatchObject({ count: 1, testModeLimited: true, samples: [{ phone: TEST_NUMBER }] });
    const campaignId = await admin.mutation(api.campaigns.start, { ...test, previewToken: preview.previewToken });
    const calls = mockFetch([ACCEPTED()]);
    await t.action(internal.campaigns.work, { campaignId });
    expect(calls.map(c => c.body)).toMatchObject([{ to: TEST_NUMBER }]);
    await settingsRow(t, false);
    expect(await admin.query(api.campaigns.preview, plan)).toMatchObject({ count: 1, alreadySent: 0 });
  });

  it("applies marketing preferences and blocks at preview, then repeats the check immediately before dispatch", async () => {
    const { t, admin, plan, start } = await fixture();
    await t.run(ctx => setBlock(ctx, "966500000003", true));
    const all = { templateId: plan.templateId, audience: { kind: "all" as const } };
    expect(await admin.query(api.campaigns.preview, all)).toMatchObject({ count: 1, blocked: 1 });
    const campaignId = await start();
    await t.run(ctx => setPreference(ctx, "966500000001", true, Date.now()));
    expect(await admin.query(api.campaigns.preview, all)).toMatchObject({ count: 0, stopped: 1, blocked: 1 });
    const calls = mockFetch([ACCEPTED()]);
    vi.setSystemTime(plan.scheduledAt);
    await t.mutation(internal.campaigns.launch, { campaignId });
    await t.action(internal.campaigns.work, { campaignId });
    expect(calls).toHaveLength(0);
    expect(await admin.query(api.campaigns.recipients, { campaignId })).toMatchObject([
      { status: "blocked", errorCode: "marketing_stopped" },
    ]);
  });

  it("keeps accepted status distinct from sent while reserving the template", async () => {
    const { t, admin, plan, start } = await fixture();
    const campaignId = await start();
    mockFetch([ACCEPTED()]);
    vi.setSystemTime(plan.scheduledAt);
    await t.mutation(internal.campaigns.launch, { campaignId });
    await t.action(internal.campaigns.work, { campaignId });
    expect(await admin.query(api.campaigns.get, { id: campaignId })).toMatchObject({
      counts: { accepted: 1, sent: 0, delivered: 0, read: 0 },
    });
    const retry = { templateId: plan.templateId, audience: plan.audience };
    expect(await admin.query(api.campaigns.preview, retry)).toMatchObject({ count: 0, alreadySent: 1 });
    const other = await approvedTemplate(t, "another_template");
    expect(await admin.query(api.campaigns.preview, { ...retry, templateId: other })).toMatchObject({ count: 1 });
  });

  it("retries a definite failure without starting the campaign automatically", async () => {
    const { t, admin, plan, start } = await fixture();
    const campaignId = await start();
    mockFetch([{ status: 400, json: { error: { code: 100, message: "mock error" } } }]);
    vi.setSystemTime(plan.scheduledAt);
    await t.mutation(internal.campaigns.launch, { campaignId });
    await t.action(internal.campaigns.work, { campaignId });
    const failed = { templateId: plan.templateId, audience: { kind: "failed" as const, campaignId } };
    expect(await admin.query(api.campaigns.preview, failed)).toMatchObject({ count: 1 });
    expect(await admin.mutation(api.campaigns.retryFailed, { campaignId })).toMatchObject({ requeued: 1 });
    expect(await admin.query(api.campaigns.get, { id: campaignId })).toMatchObject({ status: "paused", counts: { queued: 1 } });
    const calls = mockFetch([ACCEPTED()]);
    await admin.mutation(api.campaigns.resume, { campaignId });
    await t.action(internal.campaigns.work, { campaignId });
    expect(calls).toHaveLength(1);
  });

  it("requires explicit review of a changed template and refuses a stale approval", async () => {
    const { t, admin, plan, start } = await fixture();
    const campaignId = await start();
    await t.run(ctx => ctx.db.patch(plan.templateId, { bodyText: "A new message for {{1}}", contentRevision: 1 }));
    vi.setSystemTime(plan.scheduledAt);
    await t.mutation(internal.campaigns.launch, { campaignId });
    const paused = await admin.query(api.campaigns.get, { id: campaignId });
    expect(paused).toMatchObject({ status: "paused", templateChangePending: true });
    await expect(admin.mutation(api.campaigns.resume, { campaignId })).rejects.toThrow();
    const { revision, approvalRevision, contentHash } = paused!.pendingTemplate!;
    const review = { campaignId, revision, approvalRevision, contentHash };
    await expect(admin.mutation(api.campaigns.acceptTemplateChange, { ...review, revision: 0 })).rejects.toThrow();
    await admin.mutation(api.campaigns.acceptTemplateChange, review);
    await admin.mutation(api.campaigns.resume, { campaignId });
    const calls = mockFetch([ACCEPTED()]);
    await t.action(internal.campaigns.work, { campaignId });
    expect(calls).toHaveLength(1);
  });

  it("recovers abandoned claims without automatically resending an in-flight message", async () => {
    for (const dispatched of [false, true]) {
      const { t, admin, plan, start } = await fixture();
      const campaignId = await start();
      vi.setSystemTime(plan.scheduledAt);
      await t.mutation(internal.campaigns.launch, { campaignId });
      const claim = (await t.mutation(internal.campaigns.claimOne, { campaignId }))!;
      const prepared = await t.mutation(internal.whatsapp.send.prepare, {
        campaignId, to: claim.phone, recipientId: claim.recipientId, attemptId: claim.attemptId,
        sentByEmail: ADMIN, content: { type: "template", templateId: plan.templateId, greetingName: claim.greetingName },
      });
      if (!prepared.ok) throw Error("prepare failed");
      const request = { messageId: prepared.messageId, to: claim.phone };
      if (dispatched) expect((await t.mutation(internal.whatsapp.send.beginDispatch, request)).ok).toBe(true);
      vi.setSystemTime(plan.scheduledAt + 16 * 60_000);
      const result = await t.mutation(internal.campaigns.sweepStaleClaims, {});
      expect(result).toMatchObject(dispatched ? { uncertain: 1, notSent: 0 } : { uncertain: 0, notSent: 1 });
      expect((await t.mutation(internal.whatsapp.send.beginDispatch, request)).ok).toBe(false);
      expect(await admin.query(api.campaigns.recipients, { campaignId })).toMatchObject([
        { status: dispatched ? "uncertain" : "failed" },
      ]);
    }
  });

  it("pauses on rate limits before the next recipient", async () => {
    const { t, admin, plan } = await fixture();
    const input = { templateId: plan.templateId, audience: { kind: "all" as const } };
    const { previewToken } = await admin.query(api.campaigns.preview, input);
    const campaignId = await admin.mutation(api.campaigns.start, { ...input, previewToken });
    const calls = mockFetch([{ status: 429, json: { error: { code: 130429, message: "rate limit" } } }]);
    await t.action(internal.campaigns.work, { campaignId });
    expect(calls).toHaveLength(1);
    expect(await admin.query(api.campaigns.get, { id: campaignId })).toMatchObject({
      status: "paused", counts: { failed: 1, queued: 1 },
    });
  });

  it("never retries an uncertain attempt without explicit approval, then permits one attempt", async () => {
    const { t, admin, plan, start } = await fixture();
    const campaignId = await start();
    vi.setSystemTime(plan.scheduledAt);
    await t.mutation(internal.campaigns.launch, { campaignId });
    await t.action(internal.campaigns.work, { campaignId });
    expect(await admin.query(api.campaigns.get, { id: campaignId })).toMatchObject({ counts: { uncertain: 1 } });
    expect(await admin.mutation(api.campaigns.retryFailed, { campaignId })).toMatchObject({ requeued: 0 });
    const choice = { campaignId, as: "resend" as const };
    await expect(admin.mutation(api.campaigns.resolveUncertain, choice)).rejects.toThrow();
    const result = await admin.mutation(api.campaigns.resolveUncertain, { ...choice, confirmPhrase: "إعادة الإرسال" });
    expect(result.resolved).toBe(1);
    const calls = mockFetch([ACCEPTED()]);
    await admin.mutation(api.campaigns.resume, { campaignId });
    await t.action(internal.campaigns.work, { campaignId });
    await t.action(internal.campaigns.work, { campaignId });
    expect(calls).toHaveLength(1);
  });
});

describe("read-only Meta checks", () => {
  it("checks health, shared tier and onboarding before launch, even when the template is approved", async () => {
    const { admin, plan, start } = await fixture();
    const calls = mockFetch([
      { status: 200, json: { health_status: { can_send_message: "BLOCKED" }, whatsapp_business_manager_messaging_limit: "TIER_2K" } },
      { status: 200, json: { marketing_messages_onboarding_status: "ELIGIBLE" } },
    ]);
    await admin.action(api.whatsapp.graph.preflight, {});
    expect(calls[0].url).toContain("whatsapp_business_manager_messaging_limit");
    expect(calls[1].url).toContain("marketing_messages_onboarding_status");
    expect(calls.every(c => c.body === undefined)).toBe(true);
    expect((await admin.query(api.campaigns.preview, plan)).health).toMatchObject({
      blocked: true, limit: 2000, estimatedRemaining: 2000, marketing: "ELIGIBLE",
    });
    await expect(start()).rejects.toThrow(/يمنع/);
    expect(portfolioLimit("TIER_250")).toBe(250);
    expect(portfolioLimit("TIER_10K")).toBe(10_000);
    expect(portfolioLimit("TIER_UNLIMITED")).toBeUndefined();
  });

  it("distinguishes SIP-only warnings from actual messaging restrictions", async () => {
    const { admin, plan } = await fixture();
    const entities = [
      { can_send_message: "AVAILABLE", can_receive_call_sip: "BLOCKED", errors: [{ error_code: 138024 }] },
      { can_send_message: "AVAILABLE", can_receive_call_sip: "BLOCKED", errors: [{ error_code: 138025 }] },
    ];
    for (const messagingIssue of [false, true]) {
      const health = { can_send_message: "LIMITED", entities: [
        ...entities,
        messagingIssue ? { can_send_message: "LIMITED", additional_info: ["Message limit"] } : { can_send_message: "AVAILABLE" },
      ] };
      mockFetch([
        { status: 200, json: { health_status: health, whatsapp_business_manager_messaging_limit: "TIER_10K" } },
        { status: 200, json: { marketing_messages_onboarding_status: "ONBOARDED" } },
      ]);
      await admin.action(api.whatsapp.graph.preflight, {});
      expect((await admin.query(api.campaigns.preview, plan)).health).toMatchObject({
        blocked: false, status: "LIMITED", sipOnly: !messagingIssue, limit: 10_000,
      });
    }
  });

  it("compares the two previous three-day periods only when product requests complete", async () => {
    const { t, admin, plan } = await fixture();
    await t.run(ctx => ctx.db.patch(plan.templateId, { metaTemplateId: "123" }));
    const today = Math.floor(Date.now() / 86400000);
    const data_points = [1, 2, 3, 4, 5, 6].map(age => ({
      template_id: "123", start: (today - age) * 86400, delivered: 10, read: age <= 3 ? 8 : 2,
    }));
    for (const missing of [false, true]) {
      mockFetch([
        { status: 200, json: { currency: "USD" } },
        { status: 200, json: {} },
        { status: 200, json: { data: [{ data_points }] } },
        missing ? { status: 403, json: { error: { code: 10 } } } : { status: 200, json: { data: [{ data_points }] } },
      ]);
      const report = await admin.action(api.whatsapp.graph.templateReport, { templateId: plan.templateId, days: 7 });
      expect(report.previousPeriod).toEqual(missing ? undefined : { readRate: 80, readBenchmark: 20 });
    }
  });

  it("queries both products, keeps actual cost separate from rates and uses the linked ad for benchmarks", async () => {
    const { t, admin, plan } = await fixture();
    await t.run(ctx => ctx.db.patch(plan.templateId, { metaTemplateId: "123" }));
    const point = {
      template_id: "123", start: Math.floor(Date.now() / 1000) - 86400, sent: 10, delivered: 8, read: 6,
      clicked: [{ type: "url_button", button_content: "الموقع", count: 3 }, { type: "unique_url_button", count: 2 }],
      cost: [{ type: "cost_per_delivered", value: 0.25 }, { type: "amount_spent", value: 2 }],
    };
    const calls = mockFetch([
      { status: 200, json: { currency: "SAR" } },
      { status: 200, json: { ad_id: "452", cta_url_link_tracking_opted_out: false } },
      { status: 200, json: { data: [{ data_points: [point] }] } },
      { status: 403, json: { error: { code: 10 } } },
      { status: 200, json: { data: [{ marketing_messages_read_rate: "64.01", marketing_messages_read_rate_benchmark: "70.27" }] } },
    ]);
    const report = await admin.action(api.whatsapp.graph.templateReport, { templateId: plan.templateId, days: 30 });
    expect(report).toMatchObject({ currency: "SAR", missing: ["MARKETING_MESSAGES_LITE_API"], benchmarks: { readRate: 64.01, readBenchmark: 70.27 } });
    expect(report.days).toHaveLength(1);
    expect(report.days[0]).toMatchObject({ spent: 2, sent: 10, read: 6, clicks: [{ count: 3 }, { count: 2 }] });
    expect(calls[2].url).toContain("product_type=CLOUD_API");
    expect(calls[3].url).toContain("product_type=MARKETING_MESSAGES_LITE_API");
    expect(calls[4].url).toContain("/452/insights");
    expect(calls.every(c => c.body === undefined)).toBe(true);
    const old = dailyMetrics([{ data_points: [point] }], "123", "CLOUD_API", Date.now() + 8 * 86400000);
    expect(old[0].read).toBeUndefined();
    expect(old[0].clicks).toEqual([]);
    expect(old[0].spent).toBe(2);
  });
});
