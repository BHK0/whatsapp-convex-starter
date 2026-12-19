// A duplicate is an earlier non-test attempt for the same template and address.
// At planning time a queued recipient also reserves the send. At dispatch the
// first worker through the mutation wins and later attempts see it in flight.
// "sent" here reserves accepted and held messages too. It is never used to
// display delivery status, which comes from the actual message and webhooks.
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export type PriorSend = "none" | "pending" | "maybe" | "sent";
export type Stage = "plan" | "dispatch";
export type DuplicateReason = "sent" | "pending" | "uncertain";

const HANDED_OVER = new Set(["dispatching", "uncertain", "held", "accepted", "sent", "delivered", "read"]);

/** How one attempt (outbound message) counts. Pure. */
export function messageCountsAs(m: Pick<Doc<"messages">, "status" | "waMessageId">): PriorSend {
  switch (m.status) {
    case "accepted":
    case "held":
    case "sent":
    case "delivered":
    case "read":
      return "sent";
    case "failed":
      // Meta's "failed" status means the message did not reach the phone: the recipient can be contacted again.
      return "none";
    case "dispatching":
    case "uncertain":
      return "maybe";
    case "queued":
      return "pending";
    default:
      return "none";
  }
}

/** A pending campaign row reserves this template even before a message is prepared. */
export function rowCountsAs(
  r: Pick<Doc<"campaignRecipients">, "status" | "waMessageId" | "noResend">,
  messageStatus?: string,
): PriorSend {
  switch (r.status) {
    case "accepted":
    case "held":
    case "sent":
    case "delivered":
    case "read":
      return "sent";
    case "failed":
      return r.noResend ? "maybe" : "none";
    case "uncertain":
      return "maybe";
    case "sending":
      return messageStatus && HANDED_OVER.has(messageStatus) ? "maybe" : "pending";
    case "queued":
      return "pending";
    case "blocked":
      return "none";
  }
}

const ORDER: PriorSend[] = ["none", "pending", "maybe", "sent"];

type Check = {
  phone: string;
  template: Pick<Doc<"templates">, "_id">;
  stage?: Stage;
  excludeRecipientId?: Id<"campaignRecipients">;
  excludeMessageId?: Id<"messages">;
  waiveMessageIds?: Id<"messages">[];
};

export async function priorSend(ctx: QueryCtx, args: Check): Promise<PriorSend> {
  let best: PriorSend = "none";
  const waived = new Set(args.waiveMessageIds);
  // A previously anonymous conversation may now be linked to a phone number.
  // Search immutable delivery history under its former identifiers as well.
  const attemptsFor = (phone: string) => ctx.db
    .query("messages")
    .withIndex("by_phone_template", q => q.eq("phone", phone).eq("templateId", args.template._id))
    .collect();
  const attempts = await attemptsFor(args.phone);
  const aliases = await ctx.db.query("whatsappIdentities")
    .withIndex("by_history", q => q.eq("historyFor", args.phone)).collect();
  for (const alias of aliases) attempts.push(...await attemptsFor(alias.key));
  for (const m of attempts) {
    if (m._id === args.excludeMessageId || waived.has(m._id) || m.direction !== "out" || m.isTest) continue;
    const state = messageCountsAs(m);
    if (ORDER.indexOf(state) > ORDER.indexOf(best)) best = state;
  }

  const rows = await ctx.db
    .query("campaignRecipients")
    .withIndex("by_phone_template", q => q.eq("phone", args.phone).eq("templateId", args.template._id))
    .collect();
  for (const r of rows) {
    if (r._id === args.excludeRecipientId || r.testCampaign) continue;
    const message = r.status === "sending" && r.messageId ? await ctx.db.get(r.messageId) : null;
    const state = rowCountsAs(r, message?.status);
    if (ORDER.indexOf(state) > ORDER.indexOf(best)) best = state;
  }
  return best;
}

export type Eligibility =
  | { ok: true }
  | { ok: false; code: "duplicate"; prior: PriorSend; reason: DuplicateReason };

/** The waiver a recipient row may use for its own next attempt (resend approval). */
export function waiverFor(r: Doc<"campaignRecipients"> | null | undefined, attemptId?: string): Id<"messages">[] | undefined {
  if (!r?.resendWaiver?.length) return undefined;
  if (r.resendWaiverAttempt && r.resendWaiverAttempt !== attemptId) return undefined;
  return r.resendWaiver;
}

export async function sendEligibility(ctx: QueryCtx, args: Check): Promise<Eligibility> {
  const prior = await priorSend(ctx, args);
  if (prior === "none" || (args.stage === "dispatch" && prior === "pending")) return { ok: true };
  return { ok: false, code: "duplicate", prior, reason: prior === "maybe" ? "uncertain" : prior };
}
