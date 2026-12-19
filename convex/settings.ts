import { v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { requireAdmin, requireStaff } from "./lib/access";
import { userError } from "./lib/errors";
import { syncPhoneTicks } from "./lib/ticks";
import { maskPhone, normalizePhone } from "./lib/phone";
import { isTestModeOn, MAX_TEST_RECIPIENTS, normalizeTestRecipient, testRecipientSet } from "./lib/sendGuard";
import { audit, ensureSettings, readMetaPhone, readSettings, recountCampaign } from "./lib/store";

/** The exact phrase an admin must type to turn test mode OFF. */
export const TEST_MODE_OFF_PHRASE = "إيقاف وضع التجربة";

/** The latest event of a field by PROVIDER time (Meta's entry.time), not by arrival order. */
async function latestEvent(ctx: QueryCtx, field: string) {
  return await ctx.db
    .query("accountEvents")
    .withIndex("by_field_at", (q) => q.eq("field", field))
    .order("desc")
    .first();
}

/** Action timeout: a dispatch older than this has been settled by record or by the sweep. */
export const SETTLE_CAP_MS = 10 * 60 * 1000;

/** Non-test messages handed to WhatsApp (dispatching) within the action timeout. */
export async function inFlightLive(ctx: QueryCtx): Promise<number> {
  const test = testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, (await ctx.db.query("settings").first())?.extraTestRecipients);
  const since = Date.now() - SETTLE_CAP_MS;
  const rows = await ctx.db
    .query("messages")
    .withIndex("by_status", (q) => q.eq("status", "dispatching"))
    .collect();
  return rows.filter((m) => !m.isTest && !test.includes(m.phone) && (m.dispatchAt ?? m.createdAt) > since).length;
}

function parseRaw(raw: string | undefined): Record<string, any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!raw) return {};
  try {
    return JSON.parse(raw) ?? {};
  } catch {
    return {};
  }
}

/** Account-level state derived from the latest account webhooks (null when none arrived yet). */
export async function accountState(ctx: QueryCtx) {
  const name = await latestEvent(ctx, "phone_number_name_update");
  const quality = await latestEvent(ctx, "phone_number_quality_update");
  const capability = await latestEvent(ctx, "business_capability_update");
  const alert = await latestEvent(ctx, "account_alerts");
  const update = await latestEvent(ctx, "account_update");
  const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const recent = await ctx.db
    .query("accountEvents")
    .withIndex("by_receivedAt", (q) => q.gt("receivedAt", since))
    .collect();
  const n = parseRaw(name?.raw);
  const q = parseRaw(quality?.raw);
  const c = parseRaw(capability?.raw);
  return {
    /** Polled from Meta every 30 min (read-only); null until the first poll. */
    phone: await readMetaPhone(ctx),
    displayName: name
      ? {
          decision: String(n.decision ?? ""),
          requestedName: n.requested_verified_name as string | undefined,
          rejectionReason: n.rejection_reason as string | undefined,
          at: name.at,
        }
      : null,
    quality: quality
      ? {
          event: String(q.event ?? ""),
          currentLimit: (q.current_limit ?? undefined) as string | undefined,
          maxDailyConversations: (q.max_daily_conversations_per_business ?? c.max_daily_conversations_per_business ?? undefined) as
            | string
            | number
            | undefined,
          at: quality.at,
        }
      : null,
    lastAlert: alert ? { summary: alert.summary, severity: alert.severity, at: alert.at } : null,
    lastAccountUpdate: update ? { summary: update.summary, severity: update.severity, at: update.at } : null,
    warningsLast7Days: recent.filter((e) => e.severity !== "info").length,
  };
}

export const get = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireStaff(ctx);
    const settings = await readSettings(ctx);
    const numbers = testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, settings?.extraTestRecipients);
    const testMode = isTestModeOn(settings?.testMode);
    return {
      role: me.role,
      testModeOffPhrase: me.role === "admin" ? TEST_MODE_OFF_PHRASE : undefined,
      maxTestRecipients: MAX_TEST_RECIPIENTS,
      testMode,
      testRecipientMasked: numbers.length ? maskPhone(numbers[0]) : undefined,
      testRecipients: me.role === "admin" ? numbers.map(phone => ({ phone })) : [],
      testModeSettling: testMode ? await inFlightLive(ctx) : 0,
      phone: await readMetaPhone(ctx),
    };
  },
});

/** Replace the optional test list in one transaction. The primary always comes from the server. */
export const setTestRecipients = mutation({
  args: { phones: v.array(v.string()), previous: v.optional(v.array(v.string())) },
  handler: async (ctx, { phones, previous }) => {
    const me = await requireAdmin(ctx);
    const primary = normalizeTestRecipient(process.env.WHATSAPP_TEST_RECIPIENT);
    if (!primary) throw userError("اضبط رقم التجربة الأساسي أولاً");
    const numbers = new Set<string>();
    for (const raw of phones) {
      const phone = normalizePhone(raw);
      if (!phone) throw userError("أدخل الرقم الدولي مع رمز الدولة");
      if (phone !== primary) numbers.add(phone);
    }
    if (numbers.size >= MAX_TEST_RECIPIENTS) throw userError("تجاوزت الحد الأعلى لأرقام التجربة");
    const settings = await ensureSettings(ctx);
    if (previous) {
      const current = testRecipientSet(primary, settings.extraTestRecipients);
      if (previous.length !== current.length || previous.some((n, i) => current[i] !== n)) {
        throw userError("تغيّرت أرقام التجربة. أغلق النافذة وراجع القائمة الجديدة قبل الحفظ");
      }
    }
    await ctx.db.patch(settings._id, { extraTestRecipients: [...numbers] });
    await audit(ctx, me.email, "test.recipients", String(numbers.size));
  },
});

export const account = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    return await accountState(ctx);
  },
});

export const webhookFailures = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    await requireAdmin(ctx);
    const rows = await ctx.db
      .query("webhookFailures")
      .withIndex("by_at")
      .order("desc")
      .take(Math.min(Math.max(limit ?? 50, 1), 200));
    return rows.map((r) => ({ _id: r._id, at: r.at, error: r.error, bytes: r.body.length, reprocessedAt: r.reprocessedAt }));
  },
});

export const TEST_MODE_ON_REASON = "أُوقفت لأن وضع التجربة شُغّل";

/** Pause running campaigns and cancel queued outbound messages not addressed to the test number. */
async function stopLiveSends(ctx: MutationCtx) {
  const now = Date.now();
  let pausedCampaigns = 0;
  for (const c of await ctx.db.query("campaigns").collect()) {
    if (c.status === "running" || c.status === "queued") {
      await ctx.db.patch(c._id, { status: "paused", pausedReason: TEST_MODE_ON_REASON });
      pausedCampaigns++;
    }
  }
  const test = testRecipientSet(process.env.WHATSAPP_TEST_RECIPIENT, (await ctx.db.query("settings").first())?.extraTestRecipients);
  const touched = new Set<Id<"campaigns">>();
  let cancelledMessages = 0;
  const queued = await ctx.db
    .query("messages")
    .withIndex("by_status", (q) => q.eq("status", "queued"))
    .collect();
  for (const m of queued) {
    if (m.direction !== "out" || test.includes(m.phone)) continue;
    await ctx.db.patch(m._id, { status: "blocked", errorCode: "test_mode_on", errorMessage: TEST_MODE_ON_REASON, statusAt: now });
    await syncPhoneTicks(ctx, m.phone);
    await ctx.db.insert("messageEvents", {
      messageId: m._id,
      status: "blocked",
      source: "local",
      at: now,
      receivedAt: now,
      matched: true,
      errorCode: "test_mode_on",
      errorMessage: TEST_MODE_ON_REASON,
    });
    if (m.recipientId) {
      const r = await ctx.db.get(m.recipientId);
      // Never dispatched: the recipient goes back to the queue of its (now paused) campaign.
      if (r && r.status === "sending" && r.messageId === m._id) {
        touched.add(r.campaignId);
        await ctx.db.patch(r._id, { status: "queued", attemptId: undefined, attemptAt: undefined, messageId: undefined, updatedAt: now });
      }
    }
    cancelledMessages++;
  }
  // Rows a worker claimed but has not prepared yet (no message): back to their paused campaign's queue.
  const claimed = await ctx.db
    .query("campaignRecipients")
    .withIndex("by_status_attemptAt", (q) => q.eq("status", "sending"))
    .collect();
  for (const r of claimed) {
    if (r.messageId) continue;
    await ctx.db.patch(r._id, { status: "queued", attemptId: undefined, attemptAt: undefined, updatedAt: now });
    touched.add(r.campaignId);
  }
  for (const id of touched) await recountCampaign(ctx, id);
  return { pausedCampaigns, cancelledMessages };
}

export const setTestMode = mutation({
  args: { on: v.boolean(), confirmPhrase: v.optional(v.string()) },
  handler: async (ctx, { on, confirmPhrase }) => {
    const me = await requireAdmin(ctx);
    const s = await ensureSettings(ctx);
    if (on) {
      await ctx.db.patch(s._id, { testMode: true });
      // In the same transaction: nothing prepared under live mode may dispatch afterwards.
      const r = await stopLiveSends(ctx);
      const inFlight = await inFlightLive(ctx);
      await audit(ctx, me.email, "testMode.on", `أُوقفت ${r.pausedCampaigns} حملة وأُلغيت ${r.cancelledMessages} رسالة؛ ${inFlight} أُذن بإرسالها قبل التفعيل وقد تكون في الطريق`);
      return { testMode: true as const, ...r, inFlight };
    }
    if (confirmPhrase !== TEST_MODE_OFF_PHRASE) {
      throw userError(`لإيقاف وضع التجربة اكتب العبارة بالضبط: ${TEST_MODE_OFF_PHRASE}`);
    }
    await ctx.db.patch(s._id, { testMode: false });
    // Same mutation: running test campaigns stop for good (they can never be resumed outside test mode).
    for (const c of await ctx.db.query("campaigns").collect()) {
      if (c.testMode && (c.status === "running" || c.status === "queued")) {
        await ctx.db.patch(c._id, { status: "paused", pausedReason: "أُوقفت حملة التجربة لأن وضع التجربة أُطفئ؛ ابدأ إرسالاً جديداً" });
      }
    }
    await audit(ctx, me.email, "testMode.off", "إيقاف وضع التجربة: الإرسال للمستلمين الفعليين صار ممكناً");
    return { testMode: false as const };
  },
});

export const accountEvents = query({
  args: { limit: v.optional(v.number()), onlyWarnings: v.optional(v.boolean()) },
  handler: async (ctx, { limit, onlyWarnings }) => {
    await requireAdmin(ctx);
    const n = Math.min(Math.max(limit ?? 100, 1), 500);
    const rows = await ctx.db.query("accountEvents").withIndex("by_receivedAt").order("desc").take(onlyWarnings ? 500 : n);
    return (onlyWarnings ? rows.filter((r) => r.severity !== "info") : rows).slice(0, n);
  },
});
