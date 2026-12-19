// Graph API helpers OTHER than sending messages (sending lives only in ./send.ts).
// GET helpers are read-only. createOrEditTemplate writes at Meta and is only reached
// through the admin action templates.submit.
import { v } from "convex/values";
import { action, internalAction } from "../_generated/server";
import { requireAdmin } from "../lib/access";
import { userError } from "../lib/errors";
import { benchmarks, dailyMetrics, previousPeriod, type Product, type TemplateReport } from "../lib/templateMetrics";
import { internalMutation } from "../_generated/server";
import { internal } from "../_generated/api";
import { readMetaPhone } from "../lib/store";
import { vMetaPhone } from "../schema";

export const GRAPH = "https://graph.facebook.com/v25.0";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export class GraphError extends Error {
  constructor(
    message: string,
    public code: string,
    public userMessage?: string,
  ) {
    super(message);
  }
}

function token(): string {
  const t = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!t) throw new GraphError("missing token", "config", "إعدادات واتساب ناقصة في الخادم");
  return t;
}

async function parse(res: Response): Promise<Json> {
  let json: Json = {};
  try {
    json = (await res.json()) as Json;
  } catch {
    json = {};
  }
  if (!res.ok || json.error) {
    const e = json.error ?? {};
    throw new GraphError(
      String(e.message ?? `HTTP ${res.status}`),
      e.code !== undefined ? String(e.code) : `http_${res.status}`,
      e.error_user_msg ? String(e.error_user_msg) : e.error_user_title ? String(e.error_user_title) : undefined,
    );
  }
  return json;
}

export async function graphGet(path: string, params: Record<string, string> = {}): Promise<Json> {
  const url = new URL(`${GRAPH}/${path.replace(/^\//, "")}`);
  for (const [k, val] of Object.entries(params)) url.searchParams.set(k, val);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token()}` } });
  return await parse(res);
}

/** All templates of the WABA (follows paging). */
export async function listMetaTemplates(): Promise<Json[]> {
  const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  if (!waba) throw new GraphError("missing waba", "config", "معرّف حساب واتساب للأعمال غير مضبوط");
  const out: Json[] = [];
  let after: string | undefined;
  for (let page = 0; page < 20; page++) {
    const params: Record<string, string> = {
      fields: "id,name,language,status,category,rejected_reason,quality_score,components,message_send_ttl_seconds",
      limit: "100",
    };
    if (after) params.after = after;
    const json = await graphGet(`${waba}/message_templates`, params);
    out.push(...((json.data as Json[]) ?? []));
    after = json.paging?.cursors?.after;
    if (!json.paging?.next || !after) break;
  }
  return out;
}

/**
 * WRITE at Meta: create a template (POST /{waba}/message_templates), or edit a
 * rejected one (POST /{template-id}). Only called from templates.submit (admin).
 */
export async function createOrEditTemplate(payload: Json, existingMetaId?: string, keepCategory = false): Promise<Json> {
  const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  if (!waba) throw new GraphError("missing waba", "config", "معرّف حساب واتساب للأعمال غير مضبوط");
  const url = existingMetaId ? `${GRAPH}/${existingMetaId}` : `${GRAPH}/${waba}/message_templates`;
  const body = existingMetaId ? {
    ...(keepCategory ? {} : { category: payload.category }),
    components: payload.components,
    message_send_ttl_seconds: payload.message_send_ttl_seconds,
  } : payload;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return await parse(res);
}

/** The media ID required for a carousel send differs from a template review upload handle. */
export async function uploadCardImage(file: Blob) {
  const phone = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!phone) throw new GraphError("missing phone", "config");
  const data = new FormData();
  data.set("messaging_product", "whatsapp");
  data.set("type", file.type);
  data.set("file", file, file.type === "image/png" ? "card.png" : "card.jpg");
  const result = await parse(await fetch(`${GRAPH}/${phone}/media`, {
    method: "POST", headers: { Authorization: `Bearer ${token()}` }, body: data,
  }));
  if (!result.id) throw new GraphError("missing media ID", "upload");
  return String(result.id);
}

/** The Meta app the token belongs to (WHATSAPP_APP_ID when set, else asked of Graph). */
async function appId(): Promise<string> {
  const set = process.env.WHATSAPP_APP_ID ?? process.env.META_APP_ID;
  if (set) return set;
  try {
    const app = await graphGet("app", { fields: "id" });
    if (app.id) return String(app.id);
  } catch {
    // a system-user token may not read /app: ask debug_token instead
  }
  const dbg = await graphGet("debug_token", { input_token: token() });
  const id = dbg.data?.app_id;
  if (!id) throw new GraphError("no app id", "config", "تعذّر معرفة تطبيق Meta؛ اضبط WHATSAPP_APP_ID في الخادم");
  return String(id);
}

/**
 * WRITE at Meta (an upload, not a message): the sample file Meta reviews a media header from
 * (Resumable Upload API). Returns the handle for `example.header_handle`. Only called from templates.submit.
 */
export async function uploadTemplateExample(file: Blob, mime: string, filename: string): Promise<string> {
  const start = new URL(`${GRAPH}/${await appId()}/uploads`);
  start.searchParams.set("file_name", filename.replace(/[^\w.-]+/g, "_").slice(0, 100) || "header");
  start.searchParams.set("file_length", String(file.size));
  start.searchParams.set("file_type", mime);
  const session = await parse(await fetch(start, { method: "POST", headers: { Authorization: `Bearer ${token()}` } }));
  if (!session.id) throw new GraphError("no upload session", "upload", "تعذّر بدء رفع الملف إلى واتساب");
  const res = await fetch(`${GRAPH}/${String(session.id)}`, {
    method: "POST",
    headers: { Authorization: `OAuth ${token()}`, file_offset: "0", "Content-Type": mime },
    body: file,
  });
  const done = await parse(res);
  if (!done.h) throw new GraphError("no handle", "upload", "لم يُرجع واتساب معرّف الملف المرفوع");
  return String(done.h);
}

/**
 * Read-only account check for the lead: phone number display name and status,
 * quality, and which apps (with override callback) the WABA is subscribed to.
 * Run with: npx convex run whatsapp/graph:accountInfo
 */
export const accountInfo = internalAction({
  args: {},
  returns: v.any(),
  handler: async () => {
    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
    const out: Json = {};
    try {
      out.phone = await graphGet(String(phoneId), {
        fields: "verified_name,name_status,new_name_status,quality_rating,code_verification_status,platform_type,throughput,whatsapp_business_manager_messaging_limit,health_status",
      });
    } catch (e) {
      out.phoneError = e instanceof GraphError ? `${e.code}: ${e.message}` : "error";
    }
    try {
      const subs = await graphGet(`${waba}/subscribed_apps`);
      out.subscribedApps = ((subs.data as Json[]) ?? []).map((d) => ({
        app: d.whatsapp_business_api_data?.name,
        appId: d.whatsapp_business_api_data?.id,
        overrideCallbackUri: d.override_callback_uri,
      }));
    } catch (e) {
      out.subscribedAppsError = e instanceof GraphError ? `${e.code}: ${e.message}` : "error";
    }
    try {
      out.templates = (await listMetaTemplates()).map((t) => ({ name: t.name, language: t.language, status: t.status, category: t.category }));
    } catch (e) {
      out.templatesError = e instanceof GraphError ? `${e.code}: ${e.message}` : "error";
    }
    return out;
  },
});

export const saveMetaPhone = internalMutation({
  args: { phone: vMetaPhone },
  handler: async (ctx, { phone }) => {
    // Its own row: settings is read by nearly every screen, and this runs every 30 minutes.
    const prev = await readMetaPhone(ctx);
    if (prev && prev.checkedAt > phone.checkedAt) return;
    const next = phone.error ? { ...prev, ...phone, checkedAt: phone.checkedAt } : phone;
    const row = await ctx.db.query("metaPhone").first();
    if (row) await ctx.db.replace(row._id, next);
    else {
      await ctx.db.insert("metaPhone", next);
    }
    if (phone.error) return;
    const changes: string[] = [];
    if (prev?.nameStatus !== phone.nameStatus) changes.push(`حالة اسم العرض: ${prev?.nameStatus ?? "—"} ← ${phone.nameStatus ?? "—"}`);
    if (prev?.qualityRating !== phone.qualityRating) changes.push(`جودة الرقم: ${prev?.qualityRating ?? "—"} ← ${phone.qualityRating ?? "—"}`);
    if (changes.length && prev) {
      const bad = phone.nameStatus === "DECLINED" || phone.qualityRating === "RED";
      await ctx.db.insert("accountEvents", {
        at: phone.checkedAt,
        receivedAt: phone.checkedAt,
        field: "poll:phone_number",
        summary: changes.join("، "),
        severity: bad ? "critical" : phone.qualityRating === "YELLOW" ? "warning" : "info",
        handled: true,
        raw: JSON.stringify(phone),
      });
    }
  },
});

/** Refresh the same state as the cron when an admin reviews a campaign. No terms or tracking settings are changed. */
export const preflight = action({
  args: {},
  handler: async (ctx): Promise<void> => {
    await requireAdmin(ctx);
    await ctx.runAction(internal.whatsapp.graph.pollPhone, {});
  },
});

async function metricsByProduct(waba: string, id: string, product: Product, lookback: number, now: number) {
  const rows: TemplateReport["days"] = [];
  const params: Record<string, string> = {
    product_type: product,
    template_ids: `[${id}]`,
    granularity: "DAILY",
    start: String((Math.floor(now / 86400000) - lookback + 1) * 86400),
    end: String(Math.floor(now / 1000)),
    metric_types: "cost,clicked,delivered,read,sent",
  };
  for (let page = 0; page < 20; page++) {
    const result = await graphGet(`${waba}/template_analytics`, params);
    if (!Array.isArray(result.data)) break;
    rows.push(...dailyMetrics(result.data, id, product, now));
    if (!result.paging?.next) return rows;
    if (!result.paging.cursors?.after || params.after === result.paging.cursors.after) break;
    params.after = result.paging.cursors.after;
  }
  throw new Error("Incomplete template analytics");
}

/** Read existing tracking only. Enabling template analytics on a WABA is irreversible. */
export const templateReport = action({
  args: { templateId: v.id("templates"), days: v.union(v.literal(7), v.literal(30), v.literal(90)) },
  handler: async (ctx, { templateId, days }): Promise<TemplateReport> => {
    await requireAdmin(ctx);
    const t = await ctx.runQuery(internal.templates.getInternal, { id: templateId });
    const id = t?.metaTemplateId;
    const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
    if (!waba || !id || !/^\d+$/.test(id)) throw userError("لا يوجد معرّف لهذا القالب في واتساب لعرض الإحصاءات.");
    const products: Product[] = ["CLOUD_API"];
    if (t.metaCategory === "MARKETING" || t.categoryChange?.previousCategory === "MARKETING") products.push("MARKETING_MESSAGES_LITE_API");
    const now = Date.now();
    const [account, template, reports] = await Promise.all([
      graphGet(waba, { fields: "currency" }).catch(() => null),
      graphGet(id, { fields: "ad_id,cta_url_link_tracking_opted_out" }).catch(() => null),
      Promise.allSettled(products.map(product => metricsByProduct(waba, id, product, days, now))),
    ]);
    const report: TemplateReport = {
      currency: typeof account?.currency === "string" ? account.currency : undefined,
      linkTrackingOff: template?.cta_url_link_tracking_opted_out === true,
      missing: [], days: [],
    };
    reports.forEach((r, i) => {
      if (r.status === "fulfilled") report.days.push(...r.value);
      else report.missing.push(products[i]);
    });
    report.days.sort((a, b) => b.date - a.date);
    if (template?.ad_id && /^\d+$/.test(template.ad_id)) {
      const response = await graphGet(`${template.ad_id}/insights`, {
        fields: "marketing_messages_read_rate,marketing_messages_read_rate_benchmark,marketing_messages_link_btn_click_rate,marketing_messages_click_rate_benchmark",
      }).catch(() => null);
      if (response?.data?.[0]) report.benchmarks = benchmarks(response.data[0]);
    }
    if (!report.missing.length) report.previousPeriod = previousPeriod(report.days, now);
    return report;
  },
});

/** Meta sometimes rolls calling errors into an overall LIMITED status. Never suppress a messaging issue. */
function limitedToSip(health?: Json) {
  if (health?.can_send_message !== "LIMITED" || !Array.isArray(health.entities)) return false;
  let found = false;
  for (const entity of health.entities) {
    if (!entity || entity.can_send_message === "BLOCKED" || entity.additional_info?.length) return false;
    const errors = entity.errors ?? [];
    if (!Array.isArray(errors) || (entity.can_send_message !== "AVAILABLE" && !errors.length)) return false;
    for (const err of errors) {
      if (!["138024", "138025"].includes(String(err?.error_code))) return false;
      found = true;
    }
  }
  return found;
}

/** The WABA permissions may differ from phone access, so fetch them independently. */
export const pollPhone = internalAction({
  args: {},
  handler: async (ctx) => {
    const checkedAt = Date.now();
    let phone: typeof vMetaPhone.type;
    try {
      const [p, account] = await Promise.all([
        graphGet(String(process.env.WHATSAPP_PHONE_NUMBER_ID), {
          fields: "verified_name,display_phone_number,name_status,new_name_status,quality_rating,throughput,health_status,whatsapp_business_manager_messaging_limit",
        }),
        graphGet(String(process.env.WHATSAPP_BUSINESS_ACCOUNT_ID), {
          fields: "marketing_messages_onboarding_status",
        }).catch(() => null),
      ]);
      phone = {
        verifiedName: p.verified_name,
        displayPhoneNumber: p.display_phone_number ? String(p.display_phone_number).replace(/\D/g, "") : undefined,
        nameStatus: p.name_status,
        newNameStatus: p.new_name_status,
        qualityRating: p.quality_rating,
        throughputLevel: p.throughput?.level,
        canSendMessage: p.health_status?.can_send_message,
        sipOnly: limitedToSip(p.health_status),
        messagingLimit: p.whatsapp_business_manager_messaging_limit,
        marketingOnboardingStatus: account?.marketing_messages_onboarding_status,
        checkedAt,
      };
    } catch (e) {
      phone = { checkedAt, error: e instanceof GraphError ? `${e.code}: ${e.message}`.slice(0, 200) : "error" };
    }
    await ctx.runMutation(internal.whatsapp.graph.saveMetaPhone, { phone });
    return {
      canSendMessage: phone.canSendMessage,
      sipOnly: phone.sipOnly,
      messagingLimit: phone.messagingLimit,
      marketingOnboardingStatus: phone.marketingOnboardingStatus,
      failed: !!phone.error,
    };
  },
});

/** The administrator confirms publication, which cannot be undone.
 * A retry after an ambiguous response looks up the form before creating anything. */
export async function publishFlow(name: string, json: string): Promise<string> {
  const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  if (!waba) throw new GraphError("missing waba", "config");
  if (!name.trim() || !json.trim()) throw new GraphError("missing flow name or JSON", "flow");
  const list = await graphGet(waba + "/flows", { fields: "id,name,status", limit: "100" });
  const existing = list.data?.find((entry: Json) => entry.name === name);
  if (existing?.status === "PUBLISHED") return String(existing.id);
  if (existing) throw new GraphError("existing", "draft", "يوجد نموذج بالاسم نفسه. راجع حالته في مدير واتساب.");
  const result = await parse(await fetch(`${GRAPH}/${waba}/flows`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name, categories: ["OTHER"], flow_json: json, publish: true }),
  }));
  if (!result.id || result.validation_errors?.length) throw new GraphError("invalid", "flow", "راجع أخطاء النموذج في مدير واتساب.");
  const current = await graphGet(String(result.id), { fields: "status" });
  if (current.status !== "PUBLISHED") throw new GraphError("unpublished", "draft", "النموذج لم يُنشر بعد. راجع حالته في مدير واتساب.");
  return String(result.id);
}
