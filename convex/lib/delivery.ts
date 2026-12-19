import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { linkIdentity, setPreference } from "./identity";
import { nextStatus, normalizeWebhookStatus } from "./status";
import { adjustCampaignCounts } from "./store";
import { syncTicksForStatus } from "./ticks";

type Delivery = Pick<Doc<"messageEvents">, "status" | "at" | "errorCode" | "errorDetails" |
  "errorMessage" | "errorTitle" | "pricingCategory" | "billable">;

/** Same rules whether the webhook arrived before or after the API response.
 * Only the current attempt may change a campaign recipient's status. */
export async function applyDelivery(ctx: MutationCtx, msg: Doc<"messages">, s: Delivery, userId?: string) {
  if (msg.direction !== "out") return;
  const now = Date.now();
  if (userId) await linkIdentity(ctx, msg.phone, userId, s.at);
  if (s.errorCode === "131050") await setPreference(ctx, msg.phone, true, s.at);
  const incoming = normalizeWebhookStatus(s.status);
  if (!incoming) return;

  const ns = nextStatus(msg.status, incoming);
  const patch: Partial<Doc<"messages">> = {};
  if (ns) {
    patch.status = ns;
    patch.statusAt = s.at;
  }
  if (incoming === "failed" && ns) {
    patch.errorCode = s.errorCode;
    patch.errorMessage = s.errorDetails ?? s.errorMessage ?? s.errorTitle;
  }
  // Meta repeats the pricing on every status: written once, not on each.
  if (s.pricingCategory && s.pricingCategory !== msg.pricingCategory) patch.pricingCategory = s.pricingCategory;
  if (s.billable !== undefined && s.billable !== msg.billable) patch.billable = s.billable;
  if (Object.keys(patch).length) await ctx.db.patch(msg._id, patch);
  // Only this message changed: the stored ticks move from it alone when they can (lib/ticks.ts).
  if (ns) await syncTicksForStatus(ctx, msg, ns);
  const rec = msg.recipientId ? await ctx.db.get(msg.recipientId) : null;
  if (rec && rec.messageId === msg._id && rec.waMessageId === msg.waMessageId) {
    const rs = nextStatus(rec.status, incoming);
    if (rs) {
      const patch: Partial<Doc<"campaignRecipients">> = { status: rs, updatedAt: now };
      if (rs !== "failed" && !rec.sentAt) patch.sentAt = s.at;
      if (rs === "delivered") patch.deliveredAt = s.at;
      if (rs === "read") patch.readAt = s.at;
      if (rs === "failed") {
        patch.failedAt = s.at;
        patch.errorCode = s.errorCode;
        patch.errorMessage = s.errorDetails ?? s.errorMessage ?? s.errorTitle;
      }
      await ctx.db.patch(rec._id, patch);
      // The campaign's counts move with this one row (re-reading every row per status was the cost).
      await adjustCampaignCounts(ctx, rec.campaignId, rec.status, rs);
    }
  }
}
