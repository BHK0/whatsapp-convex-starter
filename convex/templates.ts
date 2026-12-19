import { ConvexError, v } from "convex/values";
import { action, internalAction, internalQuery, internalMutation, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { requireAdmin, requireStaff } from "./lib/access";
import { userError } from "./lib/errors";
import { audit } from "./lib/store";
import { applyRead, applyTemplateStatus, contentAckPending, contentHash, normalizeBody, readComponents, sendBlockedReason, type ReadComponents } from "./lib/templateContent";
import { actionError, buildCreatePayload, buttonType, cleanButton, isMediaHeader, mapMetaTemplateStatus, orderButtons, validateTemplate, HEADER_MEDIA, type TemplateHeader } from "./lib/templates";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { createOrEditTemplate, publishFlow as publishToMeta, GraphError, listMetaTemplates, uploadCardImage, uploadTemplateExample } from "./whatsapp/graph";
import { vCardText, vMetaButton, vMetaCategory, vTemplateButton, vTemplateCardInput, vTemplateHeader, vTemplateStatus } from "./schema";

/** What Meta bills now, plus an announced or completed category change. Pure. */
export function categoryView(t: Pick<Doc<"templates">, "metaCategory" | "categoryChange">) {
  const c = t.categoryChange;
  const pending = c?.kind === "impending" && c.newCategory !== t.metaCategory;
  return {
    effectiveCategory: t.metaCategory as string,
    pendingCategory: pending ? c!.newCategory : undefined,
    pendingCategoryAt: pending ? c!.effectiveAt : undefined,
    previousCategory: c?.kind === "completed" ? c.previousCategory : undefined,
  };
}

/**
 * Admin acknowledges Meta's current content. When Meta's button labels changed, the admin must give the
 * action for each label explicitly (texts = Meta's labels, same order); only then can the template be sent.
 */
export const acknowledgeContentChange = mutation({
  args: { templateId: v.id("templates"), revision: v.number(), buttons: v.optional(v.array(vTemplateButton)) },
  handler: async (ctx, { templateId, revision, buttons }) => {
    const me = await requireAdmin(ctx);
    const t = await ctx.db.get(templateId);
    if (!t) throw userError("القالب غير موجود");
    if ((t.contentRevision ?? 0) !== revision) throw userError("تغيّر القالب مرة أخرى؛ راجعه من جديد");
    if (t.importReview) await ctx.db.patch(templateId, { importReview: undefined });
    const pending = t.buttonsPending;
    if (pending?.reason === "unreadable") throw userError("تعذّرت قراءة أزرار القالب من واتساب؛ اضغط «تحديث» أولاً");
    if (pending?.reason === "verify") throw userError("القالب قيد التحقق من واتساب؛ انتظر قليلاً أو اضغط «تحديث»");
    const now = Date.now();
    if (pending?.reason === "changed") {
      const labels = pending.labels ?? [];
      if (!buttons || buttons.length !== labels.length || buttons.some((b, i) => b.text.trim() !== labels[i])) {
        throw userError("يجب تحديد إجراء لكل زر بنفس نصوص واتساب وترتيبها");
      }
      if (buttons.some((b, i) => b.action !== "none" && pending.buttons?.[i] && pending.buttons[i].type !== "QUICK_REPLY")) {
        throw userError("معرّف الإجراء لأزرار الرد السريع فقط");
      }
      const mapped = buttons.map((b, i) => {
        const m = pending.buttons?.[i];
        if (!m || m.type === "QUICK_REPLY") return cleanButton({ text: labels[i], action: b.action });
        const prev = t.buttons.find((x) => buttonType(x) === m.type);
        return cleanButton({ ...m, text: labels[i], action: "none", code: m.code ?? prev?.code });
      });
      const invalidAction = actionError(mapped);
      if (invalidAction) throw userError(invalidAction);
      await ctx.db.patch(templateId, {
        buttons: mapped,
        buttonsPending: null,
        contentRevision: revision + 1, // the confirmed mapping is new reviewed content
        contentRevisionAt: now,
        contentChangeAcknowledgedAt: now,
        updatedAt: now,
      });
    } else {
      await ctx.db.patch(templateId, { contentChangeAcknowledgedAt: now });
    }
    await audit(ctx, me.email, "template.contentAck", t.title ?? t.name);
    return null;
  },
});

/** Extra read-only fields for the UI. */
async function withViews(ctx: QueryCtx, t: Doc<"templates">) {
  return {
    ...t,
    cards: t.cards?.map(({ text, url, button, storageId }) => ({ text, url, button, storageId })),
    cardUrls: t.cards ? await Promise.all(t.cards.map((c) => ctx.storage.getUrl(c.storageId))) : undefined,
    // the header's picture, video or file, to show in the preview
    headerUrl: t.header?.storageId ? await ctx.storage.getUrl(t.header.storageId) : null,
    ...categoryView(t),
    contentChangePending: contentAckPending(t),
    // Why an otherwise APPROVED template cannot be sent now (null = nothing blocks it).
    sendBlocked: { reason: sendBlockedReason(t) },
  };
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireStaff(ctx);
    const rows = await ctx.db.query("templates").collect();
    return await Promise.all(rows.sort((a, b) => b.updatedAt - a.updatedAt).map((t) => withViews(ctx, t)));
  },
});

export const get = query({
  args: { id: v.id("templates") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const t = await ctx.db.get(id);
    return t ? await withViews(ctx, t) : null;
  },
});

const DAY = 86_400_000;
function checkEdit(t: Doc<"templates">) {
  if (t.submissionStartedAt && t.submissionStartedAt > Date.now() - 10 * 60_000) throw userError("القالب قيد الإرسال، انتظر قليلًا");
  if (t.status !== "draft" && t.status !== "REJECTED" && t.status !== "APPROVED" && t.status !== "PAUSED") {
    throw userError("حالة القالب لا تسمح بالتعديل الآن");
  }
  if (t.status === "APPROVED" || t.editFrom === "APPROVED") {
    const edits = (t.approvedEdits ?? []).filter((at) => at > Date.now() - 30 * DAY);
    if (edits.length >= 10 || edits.some((at) => at > Date.now() - DAY)) throw userError("يسمح واتساب بتعديل القالب المعتمد مرة كل 24 ساعة و10 مرات خلال 30 يومًا");
  }
}

export const save = mutation({
  args: {
    id: v.optional(v.id("templates")),
    name: v.string(),
    title: v.optional(v.string()),
    language: v.optional(v.string()),
    ttlSeconds: v.optional(v.number()),
    cards: v.optional(v.array(vTemplateCardInput)),
    metaCategory: vMetaCategory,
    bodyText: v.string(),
    exampleName: v.string(),
    buttons: v.array(vTemplateButton),
    header: v.optional(vTemplateHeader),
    footer: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const me = await requireAdmin(ctx);
    const t = {
      name: a.name.trim(),
      language: a.language ?? "ar",
      ttlSeconds: a.ttlSeconds,
      cards: a.cards?.length ? a.cards.map((c) => ({ ...c, text: c.text.trim(), button: c.button.trim(), url: c.url.trim() })) : undefined,
      metaCategory: a.metaCategory,
      bodyText: a.bodyText.replace(/\r\n/g, "\n").trim(),
      exampleName: a.exampleName.trim(),
      buttons: orderButtons(a.buttons.map(cleanButton)),
      header: await cleanHeader(ctx, a.header),
      footer: a.footer?.trim() || undefined,
    };
    const errors = validateTemplate(t);
    if (errors.length) throw userError(errors.join("، "));
    for (const card of t.cards ?? []) {
      const file = await ctx.db.system.get(card.storageId);
      if (!file?.contentType || !HEADER_MEDIA.IMAGE.mimes.includes(file.contentType) || file.size > HEADER_MEDIA.IMAGE.maxBytes) {
        throw userError("اختر صورة JPG أو PNG لكل بطاقة بحجم لا يتجاوز 5 م.ب");
      }
    }
    const sameName = await ctx.db
      .query("templates")
      .withIndex("by_name", (q) => q.eq("name", t.name))
      .collect();
    if (sameName.some((x) => x._id !== a.id && x.language === t.language)) throw userError("يوجد قالب بنفس الاسم واللغة");
    const now = Date.now();
    if (a.id) {
      const existing = await ctx.db.get(a.id);
      if (!existing) throw userError("القالب غير موجود");
      checkEdit(existing);
      if (existing.importReview) throw userError("أكّد بيانات القالب المستورد قبل تعديله");
      const editFrom = existing.editFrom ?? (existing.status === "APPROVED" || existing.status === "PAUSED" || existing.status === "REJECTED" ? existing.status : undefined);
      if (editFrom && !existing.metaTemplateId) throw userError("حدّث القوالب لجلب معرّف واتساب قبل التعديل");
      if (existing.metaTemplateId && (existing.name !== t.name || existing.language !== t.language)) throw userError("لا يمكن تغيير اسم قالب مُرسل أو لغته");
      if (editFrom === "APPROVED" && existing.metaCategory !== t.metaCategory) throw userError("لا يمكن تغيير فئة قالب معتمد");
      // A staged edit must not be sent, or replaced by a refresh of the previous approved version.
      await ctx.db.patch(a.id, {
        ...t, title: a.title?.trim() || undefined, updatedAt: now, status: "draft", editFrom,
        resetTtl: editFrom && !t.ttlSeconds && (existing.ttlSeconds || existing.resetTtl) ? true : undefined,
        contentRevision: (existing.contentRevision ?? 0) + 1, contentRevisionAt: now, buttonsPending: null,
        contentChangeAcknowledgedAt: now, rejectedReason: undefined,
      });
      await audit(ctx, me.email, "template.save", t.name);
      return a.id;
    }
    const id = await ctx.db.insert("templates", { ...t, title: a.title?.trim() || undefined, status: "draft", createdAt: now, updatedAt: now });
    await audit(ctx, me.email, "template.create", t.name);
    return id;
  },
});

/** The header as stored: only the fields its kind uses; a file's type and size come from our storage, not the browser. */
async function cleanHeader(ctx: MutationCtx, h: TemplateHeader | undefined): Promise<Doc<"templates">["header"]> {
  if (!h) return undefined;
  if (h.format === "TEXT") return { format: "TEXT", text: (h.text ?? "").trim() };
  if (h.format === "LOCATION") {
    const l = h.location;
    return {
      format: "LOCATION",
      location: l && { latitude: l.latitude, longitude: l.longitude, name: l.name?.trim() || undefined, address: l.address?.trim() || undefined },
    };
  }
  if (!h.storageId) return { format: h.format };
  const storageId = h.storageId as Id<"_storage">;
  const file = await ctx.db.system.get(storageId);
  if (!file) throw userError("لم يُعثر على الملف المرفوع؛ ارفعه مرة أخرى");
  return { format: h.format, storageId, mime: file.contentType?.split(";")[0].trim(), size: file.size, filename: h.filename?.trim() || undefined };
}

/** Where the editor uploads a header picture, video or file. Admin only. */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

export const remove = mutation({
  args: { id: v.id("templates") },
  handler: async (ctx, { id }) => {
    const me = await requireAdmin(ctx);
    const t = await ctx.db.get(id);
    if (!t) throw userError("القالب غير موجود");
    if (t.submissionStartedAt && t.submissionStartedAt > Date.now() - 10 * 60_000) throw userError("القالب قيد الإرسال، انتظر قليلًا");
    const used = (await ctx.db.query("campaigns").collect()).some((c) => c.templateId === id);
    if (used) throw userError("القالب مستخدم في حملة، لا يمكن حذفه");
    // The duplicate rule needs this template's real send history: never delete a template that was sent for real.
    const realSends = (await ctx.db.query("messages").collect()).some(
      (m) => m.templateId === id && m.direction === "out" && !m.isTest && m.status !== "blocked" && !(m.status === "failed" && !m.waMessageId),
    );
    if (realSends) throw userError("أُرسل هذا القالب من قبل؛ لا يمكن حذفه");
    await ctx.db.delete(id);
    // Storage retention belongs to the host. Chat history and other modules may share this file.
    // Only removed from the app. A template already at Meta stays there.
    await audit(ctx, me.email, "template.remove", t.name);
    return null;
  },
});

export const getInternal = internalQuery({
  args: { id: v.id("templates") },
  handler: async (ctx, { id }) => await ctx.db.get(id),
});

export const storeCardMedia = internalMutation({
  args: { id: v.id("templates"), hash: v.string(), mediaIds: v.array(v.string()), uploadedAt: v.number() },
  handler: async (ctx, { id, hash, mediaIds, uploadedAt }) => {
    const t = await ctx.db.get(id);
    if (!t?.cards || t.cards.length !== mediaIds.length || contentHash(t) !== hash) throw userError("تغيّرت بطاقات القالب قبل الإرسال");
    await ctx.db.patch(id, { cards: t.cards.map((c, i) => ({ ...c, mediaId: mediaIds[i], uploadedAt })) });
  },
});

// Uploaded media expires after 30 days. Replace the complete set together, without changing the reviewed content.
export const ensureCardMedia = internalAction({
  args: { id: v.id("templates") },
  handler: async (ctx, { id }): Promise<null> => {
    const t = await ctx.runQuery(internal.templates.getInternal, { id });
    if (!t?.cards?.length || t.status !== "APPROVED" || sendBlockedReason(t)) return null;
    const uploadedAt = Date.now();
    if (t.cards.every((c) => c.mediaId && (c.uploadedAt ?? 0) > uploadedAt - 28 * DAY)) return null;
    const mediaIds: string[] = [];
    for (const c of t.cards) {
      const blob = await ctx.storage.get(c.storageId);
      if (!blob) throw userError("صورة البطاقة غير موجودة");
      mediaIds.push(await uploadCardImage(blob));
    }
    await ctx.runMutation(internal.templates.storeCardMedia, { id, hash: contentHash(t), mediaIds, uploadedAt });
    return null;
  },
});

export const beginSubmission = internalMutation({
  args: { id: v.id("templates") },
  handler: async (ctx, { id }) => {
    const t = await ctx.db.get(id);
    if (!t || (t.status !== "draft" && t.status !== "REJECTED")) throw userError("احفظ التعديلات في مسودة أولًا");
    checkEdit(t);
    const errors = validateTemplate(t);
    if (errors.length) throw userError(errors.join("، "));
    const submissionStartedAt = Date.now();
    await ctx.db.patch(id, { submissionStartedAt });
    return { ...t, submissionStartedAt };
  },
});

export const releaseSubmission = internalMutation({
  args: { id: v.id("templates"), startedAt: v.number() },
  handler: async (ctx, { id, startedAt }) => {
    if ((await ctx.db.get(id))?.submissionStartedAt === startedAt) await ctx.db.patch(id, { submissionStartedAt: undefined });
  },
});

export const markSubmitted = internalMutation({
  args: {
    id: v.id("templates"),
    actorEmail: v.string(),
    startedAt: v.number(),
    metaTemplateId: v.string(),
    status: v.string(),
    category: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const t = await ctx.db.get(a.id);
    if (!t || t.submissionStartedAt !== a.startedAt) throw userError("تغيّرت المسودة، حدّث حالة القوالب");
    const now = Date.now();
    const status = mapMetaTemplateStatus(a.status, "PENDING");
    await applyTemplateStatus(ctx, t, status, now, "submit", { metaStatusRaw: a.status, rejectedReason: undefined });
    await ctx.db.patch(a.id, {
      metaTemplateId: a.metaTemplateId,
      submittedAt: now,
      submissionStartedAt: undefined,
      editFrom: undefined,
      resetTtl: undefined,
      approvedEdits: t.editFrom === "APPROVED" ? [...(t.approvedEdits ?? []).filter((at) => at > now - 30 * DAY), now] : t.approvedEdits,
      lastSyncedAt: now,
      updatedAt: now,
      metaCategory: a.category === "MARKETING" || a.category === "UTILITY" ? a.category : t.metaCategory,
    });
    if (a.category && a.category !== t.metaCategory) {
      await audit(ctx, "meta", "template.category", `${t.name}: صنّفه واتساب ${a.category} بدلاً من ${t.metaCategory}`);
    }
    await audit(ctx, a.actorEmail, "template.submit", `${t.name} → ${a.status}`);
  },
});

/** Submit a draft (or a rejected template, as an edit) to Meta. Admin only. */
export const submit = action({
  args: { id: v.id("templates") },
  handler: async (ctx, { id }): Promise<{ status: string }> => {
    const me = await requireAdmin(ctx);
    const t = await ctx.runMutation(internal.templates.beginSubmission, { id });
    let res: Record<string, unknown>;
    try {
      // Meta reviews a media header from a sample file uploaded to it first.
      let headerHandle: string | undefined;
      if (isMediaHeader(t.header)) {
        const blob = t.header.storageId ? await ctx.storage.get(t.header.storageId) : null;
        if (!blob) throw userError("ملف العنوان غير موجود؛ ارفعه مرة أخرى");
        headerHandle = await uploadTemplateExample(blob, t.header.mime ?? blob.type, t.header.filename ?? "header");
      }
      const cardHandles: string[] = [];
      for (const c of t.cards ?? []) {
        const blob = await ctx.storage.get(c.storageId);
        if (!blob) throw userError("صورة البطاقة غير موجودة، ارفعها من جديد");
        cardHandles.push(await uploadTemplateExample(blob, blob.type, blob.type === "image/png" ? "card.png" : "card.jpg"));
      }
      const payload = buildCreatePayload(t, { headerHandle, cardHandles });
      if (t.resetTtl) payload.message_send_ttl_seconds = t.metaCategory === "MARKETING" ? 2592000 : -1;
      res = await createOrEditTemplate(payload, t.metaTemplateId, t.editFrom === "APPROVED");
      if (!res.id && !(t.metaTemplateId && res.success === true)) throw userError("لم يؤكد واتساب استلام القالب، حدّث الحالات");
    } catch (e) {
      await ctx.runMutation(internal.templates.releaseSubmission, { id, startedAt: t.submissionStartedAt });
      if (e instanceof GraphError) throw userError(`رفض واتساب الطلب: ${e.userMessage ?? e.message} (${e.code})`);
      if (e instanceof ConvexError) throw e;
      throw userError("تعذّر الاتصال بواتساب");
    }
    const metaId = String(res.id ?? t.metaTemplateId ?? "");
    const status = String(res.status ?? "PENDING");
    await ctx.runMutation(internal.templates.markSubmitted, {
      id,
      actorEmail: me.email,
      startedAt: t.submissionStartedAt,
      metaTemplateId: metaId,
      status,
      category: res.category ? String(res.category) : undefined,
    });
    return { status };
  },
});

/** The read for an item: the parser result, or (internal/test callers) one built from bodyText + buttonLabels. */
function readFor(
  m: { read?: ReadComponents; bodyText?: string; buttonLabels?: string[] | null },
  t: Doc<"templates">,
): ReadComponents | undefined {
  if (m.read) return m.read;
  if (m.buttonLabels === null) return { ok: false };
  if (m.bodyText === undefined) return undefined;
  return { ok: true, body: normalizeBody(m.bodyText), labels: m.buttonLabels ?? t.buttons.map((b) => b.text) };
}

/** Persist "unreadable" blocks FIRST, in their own transaction, before anything else in a refresh can fail. */
export const blockUnreadable = internalMutation({
  args: { items: v.array(v.object({ id: v.string(), name: v.string(), language: v.string() })), startedAt: v.number() },
  handler: async (ctx, { items, startedAt }) => {
    for (const t of await ctx.db.query("templates").collect()) {
      if (t.editFrom || (t.status === "draft" && !t.metaTemplateId)) continue;
      const m = items.find((i) => (t.metaTemplateId && i.id === t.metaTemplateId) || (i.name === t.name && i.language === t.language));
      if (m) await applyRead(ctx, t, { ok: false }, startedAt);
    }
  },
});

export const applyMetaStatuses = internalMutation({
  args: {
    items: v.array(
      v.object({
        id: v.string(),
        name: v.string(),
        language: v.string(),
        status: v.string(),
        category: v.optional(v.string()),
        rejectedReason: v.optional(v.string()),
        qualityScore: v.optional(v.string()),
        ttlSeconds: v.optional(v.union(v.number(), v.null())),
        bodyText: v.optional(v.string()),
        /** Ordered quick-reply labels; null = unreadable/unsupported; omitted = not provided. */
        buttonLabels: v.optional(v.union(v.array(v.string()), v.null())),
        /** The single parser's result for this template's components (refreshFromMeta always sends it). */
        read: v.optional(
          v.union(
            v.object({
              ok: v.literal(true),
              body: v.string(),
              labels: v.array(v.string()),
              buttons: v.optional(v.array(vMetaButton)),
              header: v.optional(v.object({ format: v.string(), text: v.optional(v.string()) })),
              footer: v.optional(v.string()),
              cards: v.optional(v.array(vCardText)),
            }),
            v.object({ ok: v.literal(false) }),
          ),
        ),
      }),
    ),
    /** When the refresh STARTED its Graph request (our clock). Defaults to now (tests, old callers). */
    startedAt: v.optional(v.number()),
  },
  handler: async (ctx, { items, startedAt: started }) => {
    const now = Date.now();
    const startedAt = started ?? now;
    let updated = 0;
    let refetch = false;
    const templates = await ctx.db.query("templates").collect();
    for (const t of templates) {
      if (t.editFrom || (t.status === "draft" && !t.metaTemplateId) || (t.submittedAt ?? 0) > startedAt) continue;
      const m =
        items.find((i) => t.metaTemplateId && i.id === t.metaTemplateId) ??
        items.find((i) => i.name === t.name && i.language === t.language);
      if (!m) continue;
      // Status ordering against webhooks (older ignored; same second => more restrictive + re-fetch).
      const mapped = mapMetaTemplateStatus(m.status, t.status);
      const st = await applyTemplateStatus(ctx, t, mapped, startedAt, "refresh", {
        metaStatusRaw: m.status,
        rejectedReason: mapped === "REJECTED" ? (m.rejectedReason && m.rejectedReason !== "NONE" ? m.rejectedReason : t.rejectedReason) : undefined,
      });
      if (st.refetch) refetch = true;
      const patch: Partial<Doc<"templates">> = { metaTemplateId: t.metaTemplateId ?? m.id, lastSyncedAt: now };
      if (m.qualityScore && startedAt > (t.qualityUpdatedAt ?? 0)) {
        patch.qualityScore = m.qualityScore;
        patch.qualityUpdatedAt = startedAt;
      }
      // A slow refresh must not undo a later webhook or change the marketing opt-out policy.
      const currentCategory = startedAt > (t.categoryEventAt ?? 0) &&
        (m.category === "MARKETING" || m.category === "UTILITY") ? m.category : null;
      if (m.ttlSeconds !== undefined && startedAt > (t.categoryEventAt ?? 0) && startedAt >= (t.lastSyncedAt ?? 0)) {
        patch.ttlSeconds = m.ttlSeconds && m.ttlSeconds > 0 && (m.ttlSeconds !== 2592000 || t.ttlSeconds === 2592000) ? m.ttlSeconds : undefined;
      }
      if (currentCategory) patch.categoryEventAt = startedAt;
      if (currentCategory && currentCategory !== t.metaCategory) {
        if (m.ttlSeconds === undefined) patch.ttlSeconds = undefined;
        patch.metaCategory = currentCategory;
        patch.categoryChange = { kind: "completed", previousCategory: t.metaCategory, newCategory: currentCategory, at: now };
        await audit(ctx, "meta", "template.category", `${t.name}: ${t.metaCategory} ← ${m.category}`);
      }
      await ctx.db.patch(t._id, patch);
      // What Meta has approved is what we show and send.
      // Content: one read per template, applied by the strict rules in lib/templateContent.ts.
      const fresh = (await ctx.db.get(t._id))!;
      const read = readFor(m as Parameters<typeof readFor>[0], fresh);
      if (read) {
        const r = await applyRead(ctx, fresh, read, startedAt);
        if (r.reread) refetch = true;
      }
      updated++;
    }
    if (refetch) await ctx.scheduler.runAfter(30_000, internal.templates.refreshFromMeta, {});
    return updated;
  },
});

/** Pull statuses from Meta (read-only GET). */
export const refreshFromMeta = internalAction({
  args: {},
  handler: async (ctx): Promise<{ updated: number; atMeta: number }> => {
    const startedAt = Date.now(); // recorded BEFORE the Graph request
    const rows = await listMetaTemplates();
    const items = rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      language: String(r.language),
      status: String(r.status),
      category: r.category ? String(r.category) : undefined,
      rejectedReason: r.rejected_reason ? String(r.rejected_reason) : undefined,
      qualityScore: r.quality_score?.score ? String(r.quality_score.score) : undefined,
      ttlSeconds: "message_send_ttl_seconds" in r ? Number(r.message_send_ttl_seconds) || null : undefined,
      read: readComponents(r.components), // the single tolerant parser
    }));
    const unreadable = items.filter((i) => !i.read.ok).map((i) => ({ id: i.id, name: i.name, language: i.language }));
    if (unreadable.length) await ctx.runMutation(internal.templates.blockUnreadable, { items: unreadable, startedAt });
    const updated: number = await ctx.runMutation(internal.templates.applyMetaStatuses, { items, startedAt });
    return { updated, atMeta: items.length };
  },
});

export const refresh = action({
  args: {},
  handler: async (ctx): Promise<{ updated: number; atMeta: number }> => {
    await requireAdmin(ctx);
    try {
      return await ctx.runAction(internal.templates.refreshFromMeta, {});
    } catch (e) {
      if (e instanceof GraphError) throw userError(`تعذّر جلب حالة القوالب: ${e.userMessage ?? e.message}`);
      throw userError("تعذّر جلب حالة القوالب من واتساب");
    }
  },
});

// Import only templates we can send faithfully. Review examples aren't permanent media links.
// New quick replies require an explicit local mapping. A template without buttons still needs acknowledgement.
const vImport = v.object({
  id: v.string(), name: v.string(), language: v.string(), status: vTemplateStatus,
  metaCategory: vMetaCategory, ttlSeconds: v.optional(v.number()), bodyText: v.string(), exampleName: v.string(),
  buttons: v.array(vTemplateButton), header: v.optional(vTemplateHeader), footer: v.optional(v.string()),
});
export const importCompatible = internalMutation({
  args: { rows: v.array(vImport), actor: v.string() },
  handler: async (ctx, { rows, actor }) => {
    let imported = 0;
    const now = Date.now();
    const existing = await ctx.db.query("templates").collect();
    const ids = new Set(existing.map((t) => t.metaTemplateId));
    const names = new Set(existing.map((t) => `${t.name}:${t.language}`));
    for (const { id, ...t } of rows) {
      const key = `${t.name}:${t.language}`;
      if (ids.has(id) || names.has(key) || validateTemplate(t).length) continue;
      await ctx.db.insert("templates", {
        ...t, metaTemplateId: id, title: t.name, createdAt: now, updatedAt: now,
        lastSyncedAt: now, contentChangedAt: now, contentRevision: 1, importReview: true,
        buttonsPending: t.buttons.length ? {
          labels: t.buttons.map((b) => b.text), reason: "changed", at: now,
          buttons: t.buttons.map(({ action: _action, ...b }) => ({ ...b, type: buttonType(b) })),
        } : null,
      });
      ids.add(id);
      names.add(key);
      imported++;
    }
    if (imported) await audit(ctx, actor, "template.import", String(imported));
    return imported;
  },
});

export const importFromManager = action({
  args: {},
  handler: async (ctx): Promise<{ imported: number; skipped: number }> => {
    const me = await requireAdmin(ctx);
    const all = await listMetaTemplates().catch(() => { throw userError("تعذّر جلب قوالب واتساب"); });
    const rows: (typeof vImport.type)[] = [];
    for (const m of all) {
      const read = readComponents(m.components);
      const status = mapMetaTemplateStatus(String(m.status), "DISABLED");
      if (!m.id || !m.name || status === "DISABLED" || !["UTILITY", "MARKETING"].includes(m.category) || !read.ok ||
          read.cards || (read.header && read.header.format !== "TEXT")) continue;
      const row = {
        id: String(m.id), name: String(m.name), language: String(m.language), status, metaCategory: m.category,
        ttlSeconds: Number(m.message_send_ttl_seconds) > 0 && Number(m.message_send_ttl_seconds) < 2592000 ? Number(m.message_send_ttl_seconds) : undefined,
        bodyText: read.body, exampleName: m.language === "ar" ? "محمد" : "Ahmed",
        buttons: (read.buttons ?? []).map((b) => cleanButton({ ...b, action: "none" })), header: read.header, footer: read.footer,
      };
      if (!validateTemplate(row).length) rows.push(row);
    }
    let imported = 0;
    for (let i = 0; i < rows.length; i += 50) {
      imported += await ctx.runMutation(internal.templates.importCompatible, { rows: rows.slice(i, i + 50), actor: me.email });
    }
    return { imported, skipped: all.length - imported };
  },
});

export const hasPending = internalQuery({
  args: {},
  handler: async (ctx) =>
    (await ctx.db
      .query("templates")
      .withIndex("by_status", (q) => q.eq("status", "PENDING"))
      .first()) !== null,
});

/** Cron fallback: refresh while any template is PENDING. */
export const refreshPendingCron = internalAction({
  args: {},
  handler: async (ctx) => {
    const pending = await ctx.runQuery(internal.templates.hasPending, {});
    if (!pending) return null;
    try {
      await ctx.runAction(internal.templates.refreshFromMeta, {});
    } catch (e) {
      console.warn("template refresh failed", e instanceof GraphError ? e.code : "error");
    }
    return null;
  },
});

/** Publish a host-provided Flow only after an administrator confirms the immutable submission. */
export const publishFlow = action({
  args: { confirmed: v.literal(true), name: v.string(), json: v.string() },
  handler: async (ctx, { name, json }): Promise<string> => {
    await requireAdmin(ctx);
    if (!name.trim() || name.length > 255) throw userError("اكتب اسم النموذج");
    let definition;
    try {
      definition = JSON.parse(json);
    } catch {
      throw userError("راجع صيغة JSON للنموذج");
    }
    if (!Array.isArray(definition?.screens) || !definition.screens.length) throw userError("يلزم تحديد شاشة واحدة على الأقل للنموذج");
    try {
      return await publishToMeta(name.trim(), json);
    } catch (e) {
      throw userError(e instanceof GraphError && e.userMessage ? e.userMessage : "تعذّر تأكيد نشر النموذج. راجع صلاحيات الحساب وحالة النموذج في مدير واتساب.");
    }
  },
});
