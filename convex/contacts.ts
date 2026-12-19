import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireAdmin, requireStaff } from "./lib/access";
import { userError } from "./lib/errors";
import { normalizePhone } from "./lib/phone";
import { contactByPhone, conversationByPhone, ensureConversation } from "./lib/store";

export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    return await ctx.db.query("contacts").collect();
  },
});

/** One contact per international phone number. Replace fields as a set, preserve omitted values. */
export const upsert = mutation({
  args: {
    phone: v.string(),
    name: v.string(),
    greetingName: v.optional(v.string()),
    fields: v.optional(v.record(v.string(), v.string())),
    isTest: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const phone = normalizePhone(args.phone);
    if (!phone) throw userError("أدخل الرقم مع رمز الدولة");
    const name = args.name.trim();
    if (!name || name.length > 120 || (args.greetingName?.length ?? 0) > 120)
      throw userError("أدخل اسماً صالحاً");
    const entries = Object.entries(args.fields ?? {});
    if (entries.length > 50 || entries.some(([k, value]) =>
      !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k) || value.length > 1024 || /[\r\n\t]/.test(value)))
      throw userError("حقول جهة الاتصال غير صالحة");
    const old = await contactByPhone(ctx, phone);
    const updatedAt = Date.now();
    const data = { name, phone, updatedAt,
      isTest: args.isTest ?? old?.isTest ?? false,
      fields: args.fields ?? old?.fields,
      greetingName: args.greetingName?.trim() ?? old?.greetingName,
    };
    const id = old?._id ?? await ctx.db.insert("contacts", { ...data, createdAt: updatedAt });
    if (old) await ctx.db.patch(id, data);
    const chat = await conversationByPhone(ctx, phone);
    if (chat && !chat.contactId) await ctx.db.patch(chat._id, { contactId: id });
    return id;
  },
});

/** Starting a conversation does not open a service window. */
export const open = mutation({
  args: { contactId: v.id("contacts") },
  handler: async (ctx, { contactId }) => {
    await requireStaff(ctx);
    const contact = await ctx.db.get(contactId);
    if (!contact) throw userError("جهة الاتصال غير موجودة");
    const chat = await ensureConversation(ctx, contact.phone, { contactId, at: Date.now(), preview: "" });
    return chat._id;
  },
});
