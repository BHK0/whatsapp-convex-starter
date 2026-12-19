// Status ordering for outbound messages and campaign recipients.
// Statuses only move forward: queued/sending < sent < delivered < read.
// `failed` is applied unless the message already reached delivered/read.

export type RecipientStatus = "queued" | "sending" | "accepted" | "held" | "sent" | "delivered" | "read" | "failed" | "blocked" | "uncertain";
export type MessageStatus = "queued" | "dispatching" | "accepted" | "held" | "sent" | "delivered" | "read" | "failed" | "blocked" | "received" | "uncertain";

// uncertain/dispatching rank with queued: any webhook from Meta resolves them.
const RANK: Record<string, number> = {
  queued: 0,
  sending: 0,
  dispatching: 0,
  uncertain: 0,
  accepted: 0,
  held: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

/** Webhook status strings we turn into a current status. Others (e.g. "played") are history only. */
export function normalizeWebhookStatus(raw: string): "sent" | "delivered" | "read" | "failed" | null {
  const s = raw.toLowerCase();
  if (s === "sent" || s === "delivered" || s === "read" || s === "failed") return s;
  return null;
}

/** The status to store after `incoming` arrives, or null to keep `current`. */
export function nextStatus<S extends string>(current: S, incoming: "sent" | "delivered" | "read" | "failed"): S | "sent" | "delivered" | "read" | "failed" | null {
  if (current === "blocked" || current === "received") return null;
  const cur = RANK[current];
  if (incoming === "failed") {
    if (current === "failed") return null;
    if (cur !== undefined && cur >= 2) return null;
    return "failed";
  }
  const inc = RANK[incoming];
  if (current === "failed") {
    // A later delivered/read proves it arrived; a late "sent" does not undo failed.
    return inc >= 2 ? incoming : null;
  }
  if (cur === undefined) return incoming;
  return inc > cur ? incoming : null;
}
