import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { isBusinessId } from "./phone";

type Identity = Doc<"whatsappIdentities">;
export const lookup = (ctx: QueryCtx, key: string) =>
  ctx.db.query("whatsappIdentities").withIndex("by_key", q => q.eq("key", key)).unique();

async function save(ctx: MutationCtx, key: string, patch: Partial<Identity>) {
  const row = await lookup(ctx, key);
  if (row) await ctx.db.patch(row._id, patch);
  else await ctx.db.insert("whatsappIdentities", { ...patch, key });
}

export async function canonicalPhone(ctx: QueryCtx, key: string) {
  return (await lookup(ctx, key))?.canonical ?? key;
}

export async function setPreference(ctx: MutationCtx, key: string, stopped: boolean, at: number) {
  const canonical = await canonicalPhone(ctx, key);
  const old = await lookup(ctx, canonical);
  if (old?.preferenceAt !== undefined && (old.preferenceAt > at || (old.preferenceAt === at && old.stopped))) return;
  await save(ctx, canonical, { stopped, preferenceAt: at });
}

/** Only signed webhook or send-response pairs are allowed to link identifiers. A system
 * rotation keeps the original contact key but sends to the replacement BSUID. It never
 * edits the address book or opens a service window. A stale provider event cannot undo it. */
export async function linkIdentity(ctx: MutationCtx, phone: string | undefined, userId: string | undefined, at: number, previous?: string) {
  if (!userId) return;
  const id = "bsuid:" + userId;
  if (!isBusinessId(id)) return;
  const oldId = previous && isBusinessId("bsuid:" + previous) ? "bsuid:" + previous : undefined;
  const key = oldId ?? phone;
  if (!key || key === id) return;
  const canonical = await canonicalPhone(ctx, key);
  const state = await lookup(ctx, canonical);
  const alias = await lookup(ctx, id);
  if ((state?.identityAt ?? 0) > at || (alias?.identityAt ?? 0) > at) return;
  if (alias?.canonical && alias.canonical !== canonical) return;
  if (state?.target && !oldId && state.target !== id) return;
  if (oldId && state?.target && state.target !== oldId && state.target !== id) return;
  if (alias?.canonical === canonical && (!oldId || state?.target === id)) return;
  if (alias?.blocked) await setBlock(ctx, canonical, true);
  if (alias?.preferenceAt !== undefined) await setPreference(ctx, canonical, !!alias.stopped, alias.preferenceAt);
  if (canonical !== id && alias?.canonical !== canonical) await save(ctx, id, { canonical, identityAt: at });
  if (oldId) {
    await save(ctx, canonical, { target: id, identityAt: at });
    if (phone && phone !== canonical && !phone.startsWith("bsuid:")) {
      const contact = await ctx.db.query("contacts").withIndex("by_phone", q => q.eq("phone", phone)).first();
      if (!contact && !(await lookup(ctx, phone))) await save(ctx, phone, { canonical, identityAt: at });
    }
  }
  // Preserve a previously anonymous thread when the user shares a phone for the first time.
  if (canonical === id) return;
  const hidden = await ctx.db.query("conversations").withIndex("by_phone", q => q.eq("phone", id)).unique();
  if (hidden && !hidden.contactId) {
    // Immutable sends still carry the former ID. Index just the aliases with a real history.
    await save(ctx, id, { historyFor: canonical });
    const existing = await ctx.db.query("conversations").withIndex("by_phone", q => q.eq("phone", canonical)).unique();
    if (!existing) {
      const contact = await ctx.db.query("contacts").withIndex("by_phone", q => q.eq("phone", canonical)).unique();
      await ctx.db.patch(hidden._id, { phone: canonical, contactId: contact?._id });
    } else if (hidden.blockedAt && !existing.blockedAt) {
      await ctx.db.patch(existing._id, { blockedAt: hidden.blockedAt });
    }
  }
}

export async function restrictions(ctx: QueryCtx, phone: string, marketing: boolean, conversation?: Doc<"conversations"> | null) {
  const state = await lookup(ctx, phone);
  const key = state?.canonical ?? phone;
  const current = key === phone ? state : await lookup(ctx, key);
  if (marketing && current?.stopped) return "marketing_stopped";
  if (current?.blocked || conversation?.blockedAt || (conversation?.blockPendingAt ?? 0) > Date.now() - 60_000) return "user_blocked";
  if (key !== phone) return "identity_changed";
  return null;
}

export async function setBlock(ctx: MutationCtx, key: string, blocked: boolean) {
  await save(ctx, await canonicalPhone(ctx, key), { blocked });
}
