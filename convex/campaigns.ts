import { v } from "convex/values";
import { action, internalAction, internalQuery, query, internalMutation, mutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { grantForEmail, requireAdmin, requireStaff } from "./lib/access";
import { readMetaPhone } from "./lib/store";
import { portfolioLimit } from "./lib/templateMetrics";
import { matchesAudience } from "./lib/audience";
import { userError } from "./lib/errors";
import { stableHash } from "./lib/hash";
import { errorArabic } from "./lib/metaErrors";
import { isTestModeOn, testRecipientSet } from "./lib/sendGuard";
import { sendEligibility } from "./lib/eligibility";
import { adjustCampaignCounts, audit, campaignCounts, recountCampaign, ZERO_COUNTS } from "./lib/store";
import { syncPhoneTicks } from "./lib/ticks";
import { renderPlan } from "./lib/personalization";
import { restrictions } from "./lib/identity";
import { renderBody } from "./lib/templates";
import { vAudience, vRecipientStatus } from "./schema";
import type { SendResult } from "./whatsapp/send";
import {
  changeCause,
  contentHash,
  needsAcceptance,
  reviewSnapshot,
  sendBlockedReason,
  TEMPLATE_UNCONFIRMED,
  templateSendable,
} from "./lib/templateContent";

/** Recipients sent per worker run (each one claimed right before its own send). */
const PER_RUN = 10;
/** Longer than an action may run (10 min): a claim this old cannot still be held by a worker. */
export const STALE_CLAIM_MS = 15 * 60 * 1000;
export const TEST_MODE_NOTE = "وضع التجربة: سيُرسل إلى أرقام التجربة فقط";
export const RESEND_PHRASE = "إعادة الإرسال";
export const STALE_PREVIEW = "تغيّرت البيانات منذ المعاينة؛ اعرض المعاينة من جديد ثم أرسل";
export const TEST_MODE_BLOCKS_LIVE = "وضع التجربة مفعّل؛ أوقفه أولاً لاستئناف حملة حقيقية";
export const TEMPLATE_CHANGE_PENDING = "تغيّر القالب بعد المراجعة؛ راجعه واقبل التغيير أولاً";
export const TEMPLATE_CHANGED_AGAIN = "تغيّر القالب مرة أخرى؛ راجعه من جديد";
export const TEMPLATE_VERIFYING = "القالب قيد التحقق من واتساب؛ أعد المحاولة بعد قليل";
export const TEST_GROUP_ONLY_IN_TEST_MODE = "مجموعة أرقام التجربة متاحة في وضع التجربة فقط؛ اختر مجموعة من المستلمين";
export const TEST_CAMPAIGN_ONLY_IN_TEST_MODE = "حملة التجربة تُستأنف فقط في وضع التجربة وإلى رقم التجربة الحالي؛ ابدأ إرسالاً جديداً";


function greeting(g: Doc<"contacts">) {
  return g.greetingName?.trim() || g.name;
}

export const FAILED_GROUP_NO_CAMPAIGN = "الحملة المختارة غير موجودة أو كانت حملة تجربة";

/**
 * Contacts whose send failed: in one campaign, the contacts whose row there is "failed"; with no campaign,
 * the contacts whose LATEST row across real campaigns is "failed" (someone reached later is not in it).
 * The duplicate rule still decides who is really sent to.
 */
async function failedContactIds(ctx: QueryCtx, campaignId: Id<"campaigns"> | undefined): Promise<Set<Id<"contacts">>> {
  const out = new Set<Id<"contacts">>();
  if (campaignId) {
    const c = await ctx.db.get(campaignId);
    if (!c || c.testMode) throw userError(FAILED_GROUP_NO_CAMPAIGN);
    const rows = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId).eq("status", "failed"))
      .collect();
    for (const r of rows) out.add(r.contactId);
    return out;
  }
  const latest = new Map<Id<"contacts">, { at: number; failed: boolean }>();
  for (const c of await ctx.db.query("campaigns").collect()) {
    if (c.testMode) continue;
    const rows = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", c._id))
      .collect();
    for (const r of rows) {
      const at = r._creationTime;
      const seen = latest.get(r.contactId);
      if (!seen || at > seen.at) latest.set(r.contactId, { at, failed: r.status === "failed" });
    }
  }
  for (const [id, v] of latest) if (v.failed) out.add(id);
  return out;
}

async function selectRecipients(ctx: QueryCtx, template: Doc<"templates">, audience: Doc<"campaigns">["audience"]) {
  if (audience.kind === "selected" && !audience.contactIds?.length) throw userError("اختر مستلمًا واحدًا على الأقل");
  if (audience.kind !== "selected" && audience.contactIds !== undefined) throw userError("تحقق من اختيار المستلمين");
  if (audience.kind !== "failed" && audience.campaignId !== undefined) throw userError("تحقق من مجموعة الحملة");
  const settings = await ctx.db.query("settings").first();
  const testMode = isTestModeOn(settings?.testMode);
  if (audience.kind === "test" && !testMode) throw userError(TEST_GROUP_ONLY_IN_TEST_MODE);
  const selected = audience.kind === "selected" && !testMode ? new Set(audience.contactIds) : null;
  const all = selected
    ? (await Promise.all([...selected].map(id => ctx.db.get(id)))).filter(c => c !== null)
    : await ctx.db.query("contacts").collect();
  const failed = audience.kind === "failed" && !testMode ? await failedContactIds(ctx, audience.campaignId) : null;
  const audienceContacts = all.filter((g) => !g.isTest && (failed ? failed.has(g._id) : matchesAudience(g, audience)));
  let candidates: Doc<"contacts">[];
  if (testMode) {
    const test = testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, settings?.extraTestRecipients);
    candidates = all.filter((g) => test.includes(g.phone));
  } else {
    candidates = audienceContacts;
  }
  const eligible: Doc<"contacts">[] = [];
  let alreadySent = 0;
  let stopped = 0, blocked = 0;
  const incomplete: { name: string; phone: string; missing: string[] }[] = [];
  for (const g of candidates) {
    const restriction = await restrictions(ctx, g.phone, template.metaCategory === "MARKETING");
    if (restriction === "marketing_stopped") { stopped++; continue; }
    if (restriction) { blocked++; continue; }
    // Test-mode campaigns are exempt from the duplicate rule (they never count as sent either).
    const el = testMode ? ({ ok: true } as const) : await sendEligibility(ctx, { phone: g.phone, template, stage: "plan" });
    if (el.ok) {
      const { missing } = renderPlan(template, greeting(g), g);
      if (missing.length) incomplete.push({ name: g.name, phone: g.phone, missing });
      else eligible.push(g);
    }
    else alreadySent++;
  }
  eligible.sort((a, b) => (a._id < b._id ? -1 : 1));
  const token = stableHash(
    JSON.stringify([
      testMode,
      template._id,
      template.updatedAt,
      template.status,
      contentHash(template),
      audience,
      // What the admin reviewed: each recipient's id, normalised phone and rendered greeting name.
      eligible.map((g) => [g._id, g.phone, renderPlan(template, greeting(g), g).hash]),
    ]),
  );
  return { testMode, eligible, alreadySent, stopped, blocked, incomplete, audienceCount: audienceContacts.length, token };
}

async function loadTemplate(ctx: QueryCtx, templateId: Id<"templates">) {
  const t = await ctx.db.get(templateId);
  if (!t) throw userError("القالب غير موجود");
  if (t.status !== "APPROVED") throw userError("لا يمكن الإرسال إلا بقالب معتمد من واتساب");
  if (!templateSendable(t)) throw userError(sendBlockedReason(t) === "verifying" ? TEMPLATE_VERIFYING : TEMPLATE_UNCONFIRMED);
  return t;
}

/**
 * The campaigns, newest first, without their counts: those change with every send and every delivery
 * report, and would re-run this whole list each time. The app joins them from `counts` below.
 */
export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const rows = await ctx.db.query("campaigns").withIndex("by_createdAt").order("desc").collect();
    return rows.map((c) => ({ ...c, counts: { ...ZERO_COUNTS, ...c.counts } }));
  },
});

/** Every campaign's counts (one small row each): the live numbers of the campaign list. */
export const counts = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    return (await ctx.db.query("campaignCounts").collect()).map((r) => ({ campaignId: r.campaignId, counts: { ...ZERO_COUNTS, ...r.counts } }));
  },
});

/**
 * One campaign, cheap: the campaign row, its counts row and its template. The failed-row analysis
 * is campaigns.failures, so the many status updates of a send never re-run it.
 */
export const get = query({
  args: { id: v.id("campaigns") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const c = await ctx.db.get(id);
    if (!c) return null;
    const counts = await campaignCounts(ctx, c);
    const t = await ctx.db.get(c.templateId);
    const templateChangePending = c.status !== "done" && needsAcceptance(c, t);
    return {
      ...c,
      counts,
      uncertain: counts.uncertain,
      queued: counts.queued,
      templateChangePending,
      // Exactly what the admin accepts with acceptTemplateChange (the three values must be passed back).
      pendingTemplate:
        templateChangePending && t
          ? {
              revision: t.contentRevision ?? 0,
              approvalRevision: t.approvalRevision ?? 0,
              contentHash: contentHash(t),
              status: t.status,
              bodyText: t.bodyText,
              buttons: t.buttons,
              cause: changeCause(c, t),
              reviewed:
                c.templateReviewedBody !== undefined ? { bodyText: c.templateReviewedBody, buttons: c.templateReviewedButtons ?? [] } : null,
            }
          : null,
      templateVerifying: !!t && sendBlockedReason(t) === "verifying",
    };
  },
});

/** Why this campaign's failed rows are (not) retryable. notRetryable + retryableFailed = failed rows. */
export const failures = query({
  args: { id: v.id("campaigns") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const c = await ctx.db.get(id);
    if (!c) return null;
    const notRetryable = {
      closedNoResend: 0,
      sentInOtherCampaign: 0,
      pendingInOtherCampaign: 0,
      mayHaveArrived: 0,
      contactChanged: 0,
      restricted: 0,
      deliveryFailedAfterAccept: 0,
    };
    let retryableFailed = 0;
    const failed = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", id).eq("status", "failed"))
      .collect();
    for (const r of failed) {
      const why = await whyNotRetryable(ctx, c, r);
      if (why === "retryable") retryableFailed++;
      else notRetryable[why]++;
    }
    return {
      retryableFailed,
      notRetryable,
      failedClosedNoResend: notRetryable.closedNoResend,
      failedDuplicateBlocked: notRetryable.sentInOtherCampaign + notRetryable.pendingInOtherCampaign + notRetryable.mayHaveArrived,
    };
  },
});

export const recipients = query({
  args: { campaignId: v.id("campaigns"), status: v.optional(vRecipientStatus) },
  handler: async (ctx, { campaignId, status }) => {
    await requireStaff(ctx);
    const rows = status
      ? await ctx.db
          .query("campaignRecipients")
          .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId).eq("status", status))
          .collect()
      : await ctx.db
          .query("campaignRecipients")
          .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId))
          .collect();
    return await Promise.all(
      rows.map(async (r) => {
        const g = await ctx.db.get(r.contactId);
        return {
          _id: r._id,
          contactId: r.contactId,
          name: g?.name ?? r.renderedName,
          renderedName: r.renderedName,
          phone: r.phone,
          status: r.status,
          waMessageId: r.waMessageId,
          messageId: r.messageId,
          errorCode: r.errorCode,
          errorMessage: r.errorMessage,
          errorArabic: r.errorCode || r.errorMessage ? errorArabic(r.errorCode, r.errorMessage) : undefined,
          closedUncertain: !!r.noResend && r.status === "failed",
          attemptAt: r.attemptAt,
          sentAt: r.sentAt,
          deliveredAt: r.deliveredAt,
          readAt: r.readAt,
          failedAt: r.failedAt,
          updatedAt: r.updatedAt,
        };
      }),
    );
  },
});

const timing = { scheduledAt: v.optional(v.number()), expiresAt: v.optional(v.number()) };
type Timing = Pick<Doc<"campaigns">, "scheduledAt" | "expiresAt">;
const BLOCKED = "واتساب يمنع الإرسال حاليًا. راجع حالة الحساب في مدير واتساب ثم أعد المحاولة.";
const CLOSED = "انتهت مهلة الحملة أو أُلغيت. أنشئ حملة جديدة للإرسال.";

function reviewedPlan(token: string, { scheduledAt, expiresAt }: Timing) {
  for (const at of [scheduledAt, expiresAt]) {
    if (at !== undefined && (!Number.isSafeInteger(at) || at > 8640000000000000)) throw userError("تحقّق من تاريخ الإرسال");
  }
  const now = Date.now();
  if (scheduledAt !== undefined && scheduledAt <= now) throw userError("اختر موعد إرسال في المستقبل");
  if (expiresAt !== undefined && expiresAt <= (scheduledAt ?? now)) throw userError("حدّد نهاية المهلة بعد موعد الإرسال");
  return scheduledAt === undefined && expiresAt === undefined ? token : stableHash(JSON.stringify([token, scheduledAt, expiresAt]));
}

async function accountBlocked(ctx: QueryCtx) {
  return (await readMetaPhone(ctx))?.canSendMessage === "BLOCKED";
}

/** Only an estimate. Other senders share this limit and a service window may exempt a recipient. */
async function reviewHealth(ctx: QueryCtx) {
  const phone = await readMetaPhone(ctx);
  const limit = portfolioLimit(phone?.messagingLimit);
  let estimatedRemaining: number | undefined;
  if (limit && !phone?.error) {
    const recent = await ctx.db.query("messages")
      .withIndex("by_direction_kind", q => q.eq("direction", "out").eq("kind", "template").gt("createdAt", Date.now() - 86400000))
      .take(1501);
    if (recent.length <= 1500) {
      const reached = new Set(recent.filter(m => m.waMessageId && m.status !== "failed").map(m => m.phone));
      estimatedRemaining = Math.max(0, limit - reached.size);
    }
  }
  return {
    blocked: phone?.canSendMessage === "BLOCKED",
    status: phone?.error ? undefined : phone?.canSendMessage,
    sipOnly: !phone?.error && phone?.sipOnly,
    marketing: phone?.error ? undefined : phone?.marketingOnboardingStatus,
    limit: phone?.error ? undefined : limit,
    unlimited: !phone?.error && phone?.messagingLimit?.includes("UNLIMITED"),
    estimatedRemaining,
  };
}

/** Step 1 of sending: what would happen. Read-only. */
export const preview = query({
  args: { templateId: v.id("templates"), audience: vAudience, ...timing },
  handler: async (ctx, { templateId, audience, ...plan }) => {
    await requireAdmin(ctx);
    const t = await loadTemplate(ctx, templateId);
    const sel = await selectRecipients(ctx, t, audience);
    return {
      previewToken: reviewedPlan(sel.token, plan),
      health: await reviewHealth(ctx),
      count: sel.eligible.length,
      alreadySent: sel.alreadySent,
      stopped: sel.stopped, blocked: sel.blocked, incomplete: sel.incomplete,
      audienceCount: sel.audienceCount,
      testModeLimited: sel.testMode,
      testModeNote: sel.testMode ? TEST_MODE_NOTE : undefined,
      samples: sel.eligible.map((g) => ({
        name: g.name,
        phone: g.phone,
        body: renderPlan(t, greeting(g), g).body,
        urls: renderPlan(t, greeting(g), g).urls,
        headerText: t.header?.format === "TEXT" && t.header.text ? renderBody(t.header.text, greeting(g)) : undefined,
      })),
      buttons: t.buttons.map((b) => b.text),
    };
  },
});

/** Step 2 of sending: needs the token of the preview the admin saw. */
export const start = mutation({
  args: { templateId: v.id("templates"), audience: vAudience, previewToken: v.string(), ...timing },
  handler: async (ctx, { templateId, audience, previewToken, ...plan }) => {
    const me = await requireAdmin(ctx);
    const t = await loadTemplate(ctx, templateId);
    const sel = await selectRecipients(ctx, t, audience);
    if (reviewedPlan(sel.token, plan) !== previewToken) throw userError(STALE_PREVIEW);
    if (await accountBlocked(ctx)) throw userError(BLOCKED);
    if (sel.eligible.length === 0) {
      throw userError(sel.testMode ? "لا توجد جهة اتصال مطابقة لأرقام التجربة. أضف جهة اتصال برقم تجربة مسجّل أولًا." : "لا يوجد مستلمون لهذا الاختيار");
    }
    const now = Date.now();
    const campaignId = await ctx.db.insert("campaigns", {
      templateId,
      templateName: t.name,
      audience,
      status: plan.scheduledAt ? "queued" : "running",
      ...plan,
      skippedAlreadySent: sel.alreadySent,
      createdBy: me.email,
      createdAt: now,
      startedAt: plan.scheduledAt ? undefined : now,
      testMode: sel.testMode,
      // What the preview covered: the template's content revision and hash.
      ...reviewSnapshot(t),
    });
    for (const g of sel.eligible) {
      // (campaign, contact) is unique: checked through the index before every insert.
      const dup = await ctx.db
        .query("campaignRecipients")
        .withIndex("by_campaign_contact", (q) => q.eq("campaignId", campaignId).eq("contactId", g._id))
        .first();
      if (dup) continue;
      await ctx.db.insert("campaignRecipients", {
        campaignId,
        contactId: g._id,
        phone: g.phone,
        renderedName: greeting(g),
        personalizationHash: renderPlan(t, greeting(g), g).hash,
        status: "queued",
        templateId,
        testCampaign: sel.testMode,
        queuedAt: now,
        updatedAt: now,
      });
    }
    await recountCampaign(ctx, campaignId);
    await audit(
      ctx,
      me.email,
      plan.scheduledAt ? "campaign.schedule" : "campaign.start",
      `${t.title ?? t.name}: ${sel.eligible.length} مستلم${sel.testMode ? " (وضع التجربة)" : ""}، تخطّي ${sel.alreadySent} أُرسل لهم سابقاً`,
    );
    if (plan.scheduledAt) await ctx.scheduler.runAt(plan.scheduledAt, internal.campaigns.launch, { campaignId });
    else await ctx.scheduler.runAfter(0, internal.campaigns.work, { campaignId });
    if (plan.expiresAt) await ctx.scheduler.runAt(plan.expiresAt, internal.campaigns.expire, { campaignId });
    return campaignId;
  },
});

/** A live campaign is never resumed or retried while test mode is on (it would only be blocked). */
async function refuseLiveInTestMode(ctx: QueryCtx, c: Doc<"campaigns">) {
  if (c.endReason || (c.expiresAt !== undefined && c.expiresAt <= Date.now())) throw userError(CLOSED);
  const s = await ctx.db.query("settings").first();
  const testModeNow = isTestModeOn(s?.testMode);
  if (!c.testMode && testModeNow) throw userError(TEST_MODE_BLOCKS_LIVE);
  if (c.testMode) {
    // A test campaign only ever goes to the current allowlist in test mode.
    const test = testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, s?.extraTestRecipients);
    if (!testModeNow || test.length === 0) throw userError(TEST_CAMPAIGN_ONLY_IN_TEST_MODE);
    const rows = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", c._id))
      .collect();
    if (rows.some((r) => !test.includes(r.phone))) throw userError(TEST_CAMPAIGN_ONLY_IN_TEST_MODE);
  }
}

/** After re-queueing: running stays running (with a worker); paused stays paused; done becomes paused. */
async function afterRequeue(ctx: MutationCtx, c: Doc<"campaigns">, n: number) {
  if (c.status === "running") {
    await ensureWorker(ctx, c._id);
  } else if (c.status === "done" || c.status === "queued") {
    await ctx.db.patch(c._id, { status: "paused", finishedAt: undefined, pausedReason: `أُعيدت ${n} رسالة إلى الطابور؛ اضغط استئناف للإرسال` });
  }
}

/** Schedule a worker for a running campaign unless one is already pending or running. */
export async function ensureWorker(ctx: MutationCtx, campaignId: Id<"campaigns">): Promise<boolean> {
  // A worker is scheduled with a delay of at most a second and runs for minutes at most, so an active
  // one was created recently: read the last hour of jobs, not the whole (ever-growing) history.
  const since = Date.now() - 60 * 60 * 1000;
  const jobs = await ctx.db.system
    .query("_scheduled_functions")
    .withIndex("by_creation_time", (q) => q.gt("_creationTime", since))
    .collect();
  const active = jobs.some(
    (j) =>
      j.name.includes("campaigns") &&
      j.name.endsWith("work") &&
      (j.state.kind === "pending" || j.state.kind === "inProgress") &&
      (j.args[0] as { campaignId?: string } | undefined)?.campaignId === campaignId,
  );
  if (active) return false;
  await ctx.scheduler.runAfter(0, internal.campaigns.work, { campaignId });
  return true;
}

async function getCampaignOrThrow(ctx: QueryCtx, id: Id<"campaigns">) {
  const c = await ctx.db.get(id);
  if (!c) throw userError("الحملة غير موجودة");
  return c;
}

export const pause = mutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const me = await requireAdmin(ctx);
    const c = await getCampaignOrThrow(ctx, campaignId);
    if (c.status !== "running" && c.status !== "queued") throw userError("الحملة ليست قيد الإرسال");
    await ctx.db.patch(campaignId, { status: "paused", pausedReason: "أوقفها المشرف" });
    await audit(ctx, me.email, "campaign.pause", c.templateName);
    return null;
  },
});

/** Admin re-approves the template's CURRENT content for this campaign after it changed. */
export const acceptTemplateChange = mutation({
  args: { campaignId: v.id("campaigns"), revision: v.number(), approvalRevision: v.number(), contentHash: v.string() },
  handler: async (ctx, { campaignId, revision, approvalRevision, contentHash: shownHash }) => {
    const me = await requireAdmin(ctx);
    const c = await getCampaignOrThrow(ctx, campaignId);
    const t = await ctx.db.get(c.templateId);
    if (!t) throw userError("القالب غير موجود");
    if (c.status !== "paused" || !needsAcceptance(c, t)) throw userError("الحملة لا تنتظر قبول تغيير في القالب");
    if (t.status !== "APPROVED") throw userError("القالب غير معتمد من واتساب الآن؛ لا يمكن قبول التغيير");
    if (!templateSendable(t)) throw userError(sendBlockedReason(t) === "verifying" ? TEMPLATE_VERIFYING : TEMPLATE_UNCONFIRMED);
    if ((t.contentRevision ?? 0) !== revision || (t.approvalRevision ?? 0) !== approvalRevision || contentHash(t) !== shownHash) {
      throw userError(TEMPLATE_CHANGED_AGAIN);
    }
    await ctx.db.patch(campaignId, {
      ...reviewSnapshot(t),
      templateChangePending: undefined,
      pausedReason: c.status === "paused" ? "قُبل التغيير؛ اضغط استئناف للإرسال" : c.pausedReason,
    });
    await audit(ctx, me.email, "campaign.acceptTemplateChange", c.templateName);
    return null;
  },
});

export const resume = mutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const me = await requireAdmin(ctx);
    const c = await getCampaignOrThrow(ctx, campaignId);
    if (c.status !== "paused") throw userError("الحملة ليست متوقفة");
    const tNow = await ctx.db.get(c.templateId);
    if (needsAcceptance(c, tNow)) throw userError(TEMPLATE_CHANGE_PENDING);
    if (!templateSendable(tNow)) throw userError(TEMPLATE_VERIFYING);
    await refuseLiveInTestMode(ctx, c);
    if (await accountBlocked(ctx)) throw userError(BLOCKED);
    const waiting = !!c.scheduledAt && c.scheduledAt > Date.now();
    await ctx.db.patch(campaignId, {
      status: waiting ? "queued" : "running",
      startedAt: waiting ? undefined : c.startedAt ?? Date.now(),
      scheduledBy: waiting ? me.email : c.scheduledBy,
      pausedReason: undefined, finishedAt: undefined,
    });
    await audit(ctx, me.email, "campaign.resume", c.templateName);
    if (!waiting) await ensureWorker(ctx, campaignId);
    return null;
  },
});

/** May this row be sent again? Contact unchanged, and the duplicate rule (plan stage) allows it. */
async function eligibleAgain(ctx: QueryCtx, c: Doc<"campaigns">, r: Doc<"campaignRecipients">, waiveMessageIds?: Id<"messages">[]) {
  const contact = await ctx.db.get(r.contactId);
  if (!contact || contact.phone !== r.phone || (!c.testMode && contact.isTest)) return false;
  const template = await ctx.db.get(c.templateId);
  if (!template || await restrictions(ctx, r.phone, template.metaCategory === "MARKETING")) return false;
  if (c.testMode) return true;
  return (await sendEligibility(ctx, { phone: r.phone, template, excludeRecipientId: r._id, waiveMessageIds, stage: "plan" })).ok;
}

/** This row's own earlier attempts that may have reached Meta (what a resend approval waives). */
async function ownPossibleAttempts(ctx: QueryCtx, r: Doc<"campaignRecipients">): Promise<Id<"messages">[]> {
  const msgs = await ctx.db
    .query("messages")
    .withIndex("by_phone", (q) => q.eq("phone", r.phone))
    .collect();
  return msgs.filter((m) => m.recipientId === r._id && (m.status === "uncertain" || m.status === "dispatching")).map((m) => m._id);
}

type NotRetryableReason =
  | "closedNoResend"
  | "sentInOtherCampaign"
  | "pendingInOtherCampaign"
  | "mayHaveArrived"
  | "contactChanged"
  | "restricted"
  | "deliveryFailedAfterAccept";

/** Classify a failed row: retryable, or the one reason it is not. */
async function whyNotRetryable(ctx: QueryCtx, c: Doc<"campaigns">, r: Doc<"campaignRecipients">): Promise<"retryable" | NotRetryableReason> {
  if (r.noResend) return "closedNoResend";
  if (r.waMessageId) return "deliveryFailedAfterAccept";
  const contact = await ctx.db.get(r.contactId);
  if (!contact || contact.phone !== r.phone || (!c.testMode && contact.isTest)) return "contactChanged";
  const template = await ctx.db.get(c.templateId);
  if (!template) return "mayHaveArrived";
  if (await restrictions(ctx, r.phone, template.metaCategory === "MARKETING")) return "restricted";
  if (c.testMode) return "retryable";
  const el = await sendEligibility(ctx, { phone: r.phone, template, excludeRecipientId: r._id, stage: "plan" });
  if (el.ok) return "retryable";
  return el.prior === "maybe" ? "mayHaveArrived" : el.prior === "pending" ? "pendingInOtherCampaign" : "sentInOtherCampaign";
}

/** Re-queue a recipient for a fresh attempt if allowed. Never starts sending by itself. */
async function requeueIfEligible(ctx: MutationCtx, c: Doc<"campaigns">, r: Doc<"campaignRecipients">, extra: Partial<Doc<"campaignRecipients">> = {}) {
  if (!(await eligibleAgain(ctx, c, r, extra.resendWaiver))) return false;
  await ctx.db.patch(r._id, {
    status: "queued",
    errorCode: undefined,
    errorMessage: undefined,
    attemptId: undefined,
    attemptAt: undefined,
    messageId: undefined,
    queuedAt: Date.now(),
    updatedAt: Date.now(),
    ...extra,
  });
  return true;
}

export const retryFailed = mutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const me = await requireAdmin(ctx);
    const c = await getCampaignOrThrow(ctx, campaignId);
    await refuseLiveInTestMode(ctx, c);
    const failed = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId).eq("status", "failed"))
      .collect();
    let requeued = 0;
    let skippedDuplicates = 0;
    for (const r of failed) {
      // Only definite failures: Meta never accepted it, and nobody closed it as "do not resend".
      if (r.waMessageId || r.noResend) continue;
      if (await requeueIfEligible(ctx, c, r)) requeued++;
      else skippedDuplicates++;
    }
    if (requeued > 0) await afterRequeue(ctx, c, requeued);
    await recountCampaign(ctx, campaignId);
    await audit(ctx, me.email, "campaign.retryFailed", `${c.templateName}: ${requeued}`);
    return { requeued, skippedDuplicates };
  },
});

/** Close uncertain recipients: as failed (never resent), or resend after a second confirmation. */
export const resolveUncertain = mutation({
  args: {
    recipientId: v.optional(v.id("campaignRecipients")),
    campaignId: v.optional(v.id("campaigns")),
    as: v.union(v.literal("failed_no_resend"), v.literal("resend")),
    confirmPhrase: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const me = await requireAdmin(ctx);
    if ((a.recipientId ? 1 : 0) + (a.campaignId ? 1 : 0) !== 1) throw userError("حدّد مستلماً واحداً أو حملة واحدة");
    if (a.as === "resend" && a.confirmPhrase !== RESEND_PHRASE) {
      throw userError(`إعادة الإرسال قد تُوصل الرسالة مرتين. للتأكيد اكتب: ${RESEND_PHRASE}`);
    }
    if (a.as === "resend") {
      // Like resume/retry: a live campaign is never re-queued while test mode is on.
      const campaignId = a.campaignId ?? (a.recipientId ? (await ctx.db.get(a.recipientId))?.campaignId : undefined);
      const target = campaignId ? await ctx.db.get(campaignId) : null;
      if (target) await refuseLiveInTestMode(ctx, target);
    }
    let rows: Doc<"campaignRecipients">[];
    if (a.recipientId) {
      const r = await ctx.db.get(a.recipientId);
      if (!r) throw userError("المستلم غير موجود");
      rows = [r];
    } else {
      rows = await ctx.db
        .query("campaignRecipients")
        .withIndex("by_campaign_status", (q) => q.eq("campaignId", a.campaignId!).eq("status", "uncertain"))
        .collect();
    }
    rows = rows.filter((r) => r.status === "uncertain");
    if (rows.length === 0) throw userError("لا يوجد مستلم بحالة غير مؤكد");
    const now = Date.now();
    let resolved = 0;
    let skippedDuplicates = 0;
    const campaigns = new Set<Id<"campaigns">>();
    for (const r of rows) {
      const c = (await ctx.db.get(r.campaignId))!;
      campaigns.add(c._id);
      if (a.as === "failed_no_resend") {
        await ctx.db.patch(r._id, {
          status: "failed",
          noResend: true,
          errorCode: r.errorCode ?? "uncertain",
          errorMessage: "غير مؤكد: أُغلق فاشلاً دون إعادة إرسال",
          failedAt: now,
          updatedAt: now,
        });
        resolved++;
      } else if (await requeueIfEligible(ctx, c, r, { resendApprovedAt: now, resendWaiver: await ownPossibleAttempts(ctx, r), resendWaiverAttempt: undefined })) {
        resolved++;
        await afterRequeue(ctx, (await ctx.db.get(c._id))!, 1);
      } else {
        skippedDuplicates++;
      }
    }
    for (const c of campaigns) {
      await recountCampaign(ctx, c);
      await maybeFinish(ctx, c);
    }
    await audit(ctx, me.email, a.as === "resend" ? "campaign.resendUncertain" : "campaign.closeUncertain", `${resolved}`);
    return { resolved, skippedDuplicates };
  },
});

/** Admin: send a template to the test recipient only (never marks a contact). */
export const testSend = action({
  args: { templateId: v.id("templates"), sampleName: v.string(), to: v.optional(v.string()) },
  handler: async (ctx, { templateId, sampleName, to: wanted }): Promise<SendResult> => {
    const me = await requireAdmin(ctx);
    const set: string[] = await ctx.runQuery(internal.campaigns.testNumbers, {});
    if (set.length === 0) throw userError("رقم التجربة غير مضبوط في الخادم");
    // Default: the permanent test number. Any other choice must be one of the current test numbers.
    const to = wanted === undefined ? set[0] : set.find((p) => p === wanted);
    if (!to) throw userError("هذا الرقم ليس من أرقام التجربة");
    const name = sampleName.trim() || "مستلم تجربة";
    return await ctx.runAction(internal.whatsapp.send.send, {
      to,
      content: { type: "template", templateId, greetingName: name },
      sentByEmail: me.email,
      isTestSend: true,
    });
  },
});

export const testNumbers = internalQuery({
  args: {},
  handler: async (ctx) => {
    const s = await ctx.db.query("settings").first();
    return testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, s?.extraTestRecipients);
  },
});

// ---------------- worker ----------------

/** A paused or cancelled campaign must never wake up when its scheduled start arrives. */
async function launchDue(ctx: MutationCtx, c: Doc<"campaigns">) {
  if (c.status !== "queued" || !c.scheduledAt || c.scheduledAt > Date.now()) return;
  if (c.expiresAt && c.expiresAt <= Date.now()) return await closeQueue(ctx, c, "expired", "system");
  const template = await ctx.db.get(c.templateId);
  let reason: string | undefined;
  if ((await grantForEmail(ctx, c.scheduledBy ?? c.createdBy))?.role !== "admin") reason = "لم يعد من جدْول الحملة مشرفًا";
  else if (needsAcceptance(c, template)) reason = TEMPLATE_CHANGE_PENDING;
  else if (!templateSendable(template)) reason = TEMPLATE_VERIFYING;
  else if (await accountBlocked(ctx)) reason = BLOCKED;
  else {
    try {
      await refuseLiveInTestMode(ctx, c);
    } catch (err) {
      if (!(err instanceof Error) || !("data" in err)) throw err;
      reason = c.testMode ? TEST_CAMPAIGN_ONLY_IN_TEST_MODE : TEST_MODE_BLOCKS_LIVE;
    }
  }
  if (reason) {
    await ctx.db.patch(c._id, { status: "paused", pausedReason: reason });
    await audit(ctx, "system", "campaign.pause", c.templateName);
    return;
  }
  await ctx.db.patch(c._id, { status: "running", startedAt: Date.now() });
  await audit(ctx, "system", "campaign.start", c.templateName);
  await ctx.scheduler.runAfter(0, internal.campaigns.work, { campaignId: c._id });
}

export const launch = internalMutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const c = await ctx.db.get(campaignId);
    if (c) await launchDue(ctx, c);
  },
});

/** Release pending duplicate reservations. An attempt already dispatched to Meta keeps its own outcome. */
async function closeQueue(ctx: MutationCtx, c: Doc<"campaigns">, reason: "expired" | "cancelled", actor: string) {
  if (c.status === "done") return;
  const now = Date.now();
  const errorCode = "campaign_" + reason;
  const errorMessage = reason === "expired" ? "انتهت مهلة الإرسال قبل وصول الدور" : "ألغى المشرف الإرسال";
  for (const status of ["queued", "sending"] as const) {
    const rows = await ctx.db.query("campaignRecipients").withIndex("by_campaign_status", q => q.eq("campaignId", c._id).eq("status", status)).collect();
    for (const row of rows) {
      if (row.messageId) {
        const message = await ctx.db.get(row.messageId);
        if (message && message.status !== "queued") continue;
        if (message) {
          await ctx.db.patch(message._id, { status: "blocked", errorMessage, errorCode, statusAt: now });
          await ctx.db.insert("messageEvents", { messageId: message._id, status: "blocked", source: "local", at: now, receivedAt: now, matched: true, errorMessage, errorCode });
          await syncPhoneTicks(ctx, row.phone);
        }
      }
      await ctx.db.patch(row._id, { status: "blocked", errorCode, errorMessage, updatedAt: now, noResend: true });
    }
  }
  await ctx.db.patch(c._id, { endReason: reason, status: "done", finishedAt: now, pausedReason: undefined });
  await recountCampaign(ctx, c._id);
  await audit(ctx, actor, "campaign." + reason, c.templateName);
}

export const expire = internalMutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const c = await ctx.db.get(campaignId);
    if (c?.expiresAt && c.expiresAt <= Date.now()) await closeQueue(ctx, c, "expired", "system");
  },
});

export const cancel = mutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const me = await requireAdmin(ctx);
    await closeQueue(ctx, await getCampaignOrThrow(ctx, campaignId), "cancelled", me.email);
  },
});

async function maybeFinish(ctx: MutationCtx, campaignId: Id<"campaigns">) {
  const c = await ctx.db.get(campaignId);
  if (!c) return;
  const counts = await recountCampaign(ctx, campaignId);
  if (counts.queued === 0 && counts.sending === 0 && c.status !== "done" && c.status !== "paused") {
    await ctx.db.patch(campaignId, { status: "done", finishedAt: Date.now() });
  }
}

/** Claim ONE queued recipient, right before sending it. */
export const claimOne = internalMutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const c = await ctx.db.get(campaignId);
    if (!c || c.status !== "running") return null;
    if (c.expiresAt && c.expiresAt <= Date.now()) {
      await closeQueue(ctx, c, "expired", "system");
      return null;
    }
    if (c.scheduledAt && c.scheduledAt > Date.now()) return null;
    const r = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId).eq("status", "queued"))
      .first();
    if (!r) return null;
    const now = Date.now();
    const attemptId = `${r._id}:${now}:${Math.random().toString(36).slice(2, 10)}`;
    await ctx.db.patch(r._id, { status: "sending", attemptId, attemptAt: now, messageId: undefined, updatedAt: now });
    await adjustCampaignCounts(ctx, campaignId, "queued", "sending");
    return { templateId: c.templateId, createdBy: c.createdBy, recipientId: r._id, attemptId, phone: r.phone, greetingName: r.renderedName };
  },
});

export const pauseForRateLimit = internalMutation({
  args: { campaignId: v.id("campaigns"), code: v.string() },
  handler: async (ctx, { campaignId, code }) => {
    if ((await ctx.db.get(campaignId))?.status !== "running") return;
    await ctx.db.patch(campaignId, {
      status: "paused",
      pausedReason: `توقّفت الحملة تلقائياً: واتساب طلب الإبطاء (حد الإرسال ${code}). استأنفها بعد بضع دقائق.`,
    });
    await audit(ctx, "system", "campaign.rateLimited", code);
  },
});

export const afterRun = internalMutation({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    const c = await ctx.db.get(campaignId);
    if (!c) return;
    const queued = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_campaign_status", (q) => q.eq("campaignId", campaignId).eq("status", "queued"))
      .first();
    if (queued && c.status === "running") {
      await ctx.scheduler.runAfter(1000, internal.campaigns.work, { campaignId });
      return;
    }
    await maybeFinish(ctx, campaignId);
  },
});

export const work = internalAction({
  args: { campaignId: v.id("campaigns") },
  handler: async (ctx, { campaignId }) => {
    for (let i = 0; i < PER_RUN; i++) {
      const claim = await ctx.runMutation(internal.campaigns.claimOne, { campaignId });
      if (!claim) break;
      const res: SendResult = await ctx.runAction(internal.whatsapp.send.send, {
        to: claim.phone,
        content: { type: "template", templateId: claim.templateId, greetingName: claim.greetingName },
        sentByEmail: claim.createdBy,
        campaignId,
        recipientId: claim.recipientId,
        attemptId: claim.attemptId,
      });
      if (res.rateLimited) {
        await ctx.runMutation(internal.campaigns.pauseForRateLimit, { campaignId, code: res.errorCode ?? "rate" });
        break;
      }
    }
    await ctx.runMutation(internal.campaigns.afterRun, { campaignId });
    return null;
  },
});

/**
 * Cron: claims older than STALE_CLAIM_MS (longer than any action can run, so no worker still holds
 * them). If the message was handed to Meta (dispatching) or there is no proof it was not, the row
 * becomes `uncertain`. If the message provably never left (still queued, or no message), the row is
 * a definite failure that retryFailed may re-queue, and the stale message is closed so it can never
 * be dispatched. Manual messages stuck in queued/dispatching are closed the same way.
 */
export const sweepStaleClaims = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const cutoff = now - STALE_CLAIM_MS;
    const stale = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_status_attemptAt", (q) => q.eq("status", "sending").lt("attemptAt", cutoff))
      .collect();
    const touched = new Set<Id<"campaigns">>();
    const phones = new Set<string>();
    let uncertain = 0;
    let notSent = 0;
    for (const r of stale) {
      const msg = r.messageId ? await ctx.db.get(r.messageId) : null;
      touched.add(r.campaignId);
      if (msg && (msg.status === "accepted" || msg.status === "held")) {
        await ctx.db.patch(r._id, { status: msg.status, waMessageId: msg.waMessageId, updatedAt: now });
      } else if (msg && (msg.status === "sent" || msg.status === "delivered" || msg.status === "read")) {
        await ctx.db.patch(r._id, { status: msg.status, waMessageId: msg.waMessageId, sentAt: msg.dispatchAt ?? now, updatedAt: now });
      } else if (msg && (msg.status === "failed" || msg.status === "blocked")) {
        await ctx.db.patch(r._id, { status: msg.status, errorCode: msg.errorCode, errorMessage: msg.errorMessage, failedAt: now, updatedAt: now });
        notSent++;
      } else if (!msg || msg.status === "queued") {
        if (msg) await ctx.db.patch(msg._id, { status: "failed", errorCode: "stale_claim", errorMessage: "لم تُرسل: توقّف العامل قبل الإرسال", statusAt: now });
        if (msg) phones.add(msg.phone);
        await ctx.db.patch(r._id, { status: "failed", errorCode: "stale_claim", errorMessage: "لم تُرسل: توقّف العامل قبل الإرسال", failedAt: now, updatedAt: now });
        notSent++;
      } else {
        if (msg.status === "dispatching") await ctx.db.patch(msg._id, { status: "uncertain", errorCode: "stale_claim", errorMessage: errorArabic("stale_claim"), statusAt: now });
        if (msg.status === "dispatching") phones.add(msg.phone);
        await ctx.db.patch(r._id, { status: "uncertain", errorCode: "stale_claim", errorMessage: errorArabic("stale_claim"), updatedAt: now });
        uncertain++;
      }
    }
    for (const status of ["queued", "dispatching"] as const) {
      const msgs = await ctx.db
        .query("messages")
        .withIndex("by_status", (q) => q.eq("status", status).lt("createdAt", cutoff))
        .collect();
      for (const m of msgs) {
        if (m.recipientId) {
          const r = await ctx.db.get(m.recipientId);
          if (r && r.status === "sending" && r.messageId === m._id) continue; // handled above via attemptAt
        }
        await ctx.db.patch(m._id, {
          status: status === "queued" ? "failed" : "uncertain",
          errorCode: "stale_claim",
          errorMessage: status === "queued" ? "لم تُرسل: توقّف الإرسال قبل تسليمها لواتساب" : errorArabic("stale_claim"),
          statusAt: now,
        });
        phones.add(m.phone);
      }
    }
    for (const phone of phones) await syncPhoneTicks(ctx, phone);
    for (const c of touched) await maybeFinish(ctx, c);
    // Worker recovery: a running campaign with queued rows and no worker gets one.
    let workersStarted = 0;
    // Also recover a missed scheduled launch. launchDue checks the current status atomically.
    for (const c of await ctx.db.query("campaigns").withIndex("by_status", q => q.eq("status", "queued")).collect()) {
      await launchDue(ctx, c);
    }
    for (const c of await ctx.db
      .query("campaigns")
      .withIndex("by_status", (q) => q.eq("status", "running"))
      .collect()) {
      const q = await ctx.db
        .query("campaignRecipients")
        .withIndex("by_campaign_status", (x) => x.eq("campaignId", c._id).eq("status", "queued"))
        .first();
      if (!q) continue;
      if (await ensureWorker(ctx, c._id)) workersStarted++;
    }
    return { uncertain, notSent, workersStarted };
  },
});
