import type { QueryCtx } from "../_generated/server";
import { userError } from "./errors";

// Replace this adapter with the host's membership lookup. The stable actor key
// used to re-authorize pending sends is the verified, lower-case email here.
type Principal = { email: string; userId: string; role: "admin" | "member" };

function includes(csv: string | undefined, email: string) {
  return !!email && !!csv?.split(",").some(value => value.trim().toLowerCase() === email);
}

export async function grantForEmail(_ctx: Pick<QueryCtx, "auth">, raw: string): Promise<Principal | null> {
  const email = raw.trim().toLowerCase();
  const role = includes(process.env.WHATSAPP_ADMINS, email) ? "admin"
    : includes(process.env.WHATSAPP_MEMBERS, email) ? "member" : null;
  return role ? { email, userId: email, role } : null;
}

export async function requireStaff(ctx: Pick<QueryCtx, "auth">) {
  const identity = await ctx.auth.getUserIdentity();
  const grant = identity?.emailVerified === true && identity.email
    ? await grantForEmail(ctx, identity.email) : null;
  if (!grant) throw userError("هذا الحساب غير مخوّل");
  return grant;
}

export const requireInboxAccess = requireStaff;

export async function requireAdmin(ctx: Pick<QueryCtx, "auth">) {
  const me = await requireStaff(ctx);
  if (me.role !== "admin") throw userError("هذه العملية للمشرف فقط");
  return me;
}
