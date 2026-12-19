import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

type Newest = { id: Id<"messages">; at: number };
export type ConversationTick = { direction?: "in" | "out"; status?: Doc<"messages">["status"]; messageId?: Id<"messages">; newest?: Newest };

const newestOf = (newestFirst: Doc<"messages">[]): Newest | undefined =>
  newestFirst[0] ? { id: newestFirst[0]._id, at: newestFirst[0].createdAt } : undefined;

const CHAT_LINE = 8;

/**
 * The chat-list ticks from a conversation's messages, newest first. Pure. WhatsApp's way: ticks before a
 * message we sent; a line that says "reacted with…" carries none; a reaction that was taken off or did not
 * go out is skipped, since the line shows the message before it.
 */
export function conversationTickFrom(newestFirst: Doc<"messages">[]): ConversationTick {
  const top = newestFirst[0];
  const reacted = top?.kind === "reaction" && top.body !== "" && top.status !== "failed" && top.status !== "blocked";
  const last = reacted ? undefined : newestFirst.slice(0, CHAT_LINE).find((m) => m.kind !== "reaction");
  const tick: ConversationTick = {};
  if (last) {
    tick.direction = last.direction;
    tick.status = last.status;
    tick.messageId = last._id;
  }
  const newest = newestOf(newestFirst);
  if (newest) tick.newest = newest;
  return tick;
}

/** A conversation's chat-list tick: stored, else computed. */
export async function conversationTick(ctx: QueryCtx, c: Doc<"conversations">): Promise<ConversationTick> {
  if (c.tick) return c.tick;
  return conversationTickFrom(await chatLine(ctx, c._id));
}

/**
 * The newest messages a chat-list tick needs: the newest one alone decides it unless it is a reaction
 * (then the line looks further back, up to CHAT_LINE).
 */
async function chatLine(ctx: QueryCtx, conversationId: Id<"conversations">) {
  const newest = (q: QueryCtx["db"]) =>
    q
      .query("messages")
      .withIndex("by_conversation", (x) => x.eq("conversationId", conversationId))
      .order("desc");
  const top = await newest(ctx.db).take(1);
  return top[0]?.kind === "reaction" ? await newest(ctx.db).take(CHAT_LINE) : top;
}

const sameTick = (a: object | undefined, b: object) => JSON.stringify(a ?? null) === JSON.stringify(b);

export async function syncPhoneTicks(ctx: MutationCtx, phone: string) {
  const conv = await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .unique();
  if (conv) {
    const tick = conversationTickFrom(await chatLine(ctx, conv._id));
    if (!sameTick(conv.tick, tick)) await ctx.db.patch(conv._id, { tick });
  }
}

/** Was this message among the ones the stored tick was computed from? */
function covered(newest: Newest | undefined, m: Doc<"messages">) {
  return !!newest && (newest.id === m._id || m.createdAt < newest.at);
}

/**
 * After a status update of ONE message (`before` = the message as it was; `next` = its new status):
 * move the stored ticks from that message alone, without reading the number's history. Whenever the
 * stored ticks cannot prove the answer (no ids yet, a newer message, a reaction, a status that leaves
 * or enters what the ticks count), it falls back to syncPhoneTicks.
 */
export async function syncTicksForStatus(
  ctx: MutationCtx,
  before: Doc<"messages">,
  next: Doc<"messages">["status"],
) {
  const full = () => syncPhoneTicks(ctx, before.phone);
  if (before.kind === "reaction" || next === "blocked" || next === "received" || before.status === "blocked") return await full();
  const conv = await ctx.db
    .query("conversations")
    .withIndex("by_phone", (q) => q.eq("phone", before.phone))
    .unique();
  const patches: Array<() => Promise<void>> = [];
  if (conv) {
    const t = conv.tick;
    if (!t || !covered(t.newest, before)) return await full();
    if (t.messageId === before._id && t.status !== next) {
      const tick = { ...t, status: next };
      patches.push(() => ctx.db.patch(conv._id, { tick }));
    }
  }
  for (const p of patches) await p();
}
