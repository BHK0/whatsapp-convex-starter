// Pure parsing of WhatsApp Business Account webhooks into plain records.
// Shapes follow https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/
// (messages, messages/status, messages/button, messages/interactive, message_template_status_update,
// message_template_quality_update, message_template_components_update, template_category_update,
// phone_number_name_update, phone_number_quality_update, account_update, account_alerts,
// business_capability_update).
import { flowResponse } from "./flowResponse";
import { digitsOnly } from "./phone";
import { stableHash } from "./hash";

export type InboundMessage = {
  waMessageId: string;
  phone: string; // digits, or "bsuid:<id>" when Meta hides the number
  profileName?: string;
  userId?: string;
  flow?: NonNullable<ReturnType<typeof flowResponse>>;
  at: number; // ms
  /** "reaction": `body` is the emoji ("" when the contact took it off) and `contextWaMessageId` the message it is on. */
  kind: "text" | "button" | "interactive" | "media" | "reaction" | "other";
  body: string;
  buttonPayload?: string;
  /** the earlier message this one answers (a quoted reply, or the template a pressed button belongs to) */
  contextWaMessageId?: string;
  /** forwarded from another chat */
  forwarded?: boolean;
  media?: InboundMedia;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  contacts?: { name: string; phones: string[] }[];
};

export type MediaType = "image" | "video" | "audio" | "voice" | "document" | "sticker";
export type InboundMedia = { type: MediaType; waMediaId?: string; mime?: string; filename?: string; caption?: string };

export type StatusEvent = {
  /** waMessageId|status|provider timestamp: a repeat of the same event has the same key. */
  eventKey: string;
  waMessageId: string;
  status: string; // raw: sent, delivered, read, failed, played...
  at: number;
  recipient?: string;
  recipientUserId?: string;
  errorCode?: string;
  errorTitle?: string;
  errorMessage?: string;
  errorDetails?: string;
  pricingCategory?: string;
  pricingModel?: string;
  pricingType?: string;
  billable?: boolean;
  conversationOriginType?: string;
  metaConversationId?: string;
};

export type TemplateEvent = { eventKey: string } & (
  | { type: "status"; templateId?: string; name?: string; language?: string; event: string; reason?: string; category?: string; detail?: string; at: number; raw: string }
  | { type: "quality"; templateId?: string; name?: string; language?: string; previous?: string; next: string; at: number; raw: string }
  | { type: "components"; templateId?: string; name?: string; language?: string; bodyText?: string; hasOtherButtons?: boolean; at: number; raw: string }
  | { type: "category"; templateId?: string; name?: string; language?: string; previous?: string; next: string; correct?: string; effectiveAt?: number; at: number; raw: string }
);

export type AccountEvent = {
  /** field|provider time|content hash. */
  eventKey: string;
  field: string;
  at: number;
  summary: string;
  severity: "info" | "warning" | "critical";
  handled: boolean;
  raw: string;
};

export type ParsedWebhook = {
  messages: InboundMessage[];
  identities: { phone?: string; userId: string; previous?: string; at: number }[];
  preferences: { phone: string; userId?: string; stopped: boolean; at: number }[];
  statuses: StatusEvent[];
  templateEvents: TemplateEvent[];
  accountEvents: AccountEvent[];
  ignored: number; // changes for another phone number / WABA
};

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const MAX_RAW = 8000;
function rawJson(value: unknown): string {
  const s = JSON.stringify(value ?? null);
  return s.length > MAX_RAW ? s.slice(0, MAX_RAW) + "…" : s;
}

function str(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return undefined;
}

/** Meta timestamps are unix seconds (string or number). */
export function metaTime(v: unknown, fallback: number): number {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
}

export const MEDIA_LABEL: Record<string, string> = {
  image: "[صورة]",
  video: "[فيديو]",
  audio: "[مقطع صوتي]",
  voice: "[رسالة صوتية]",
  document: "[مستند]",
  sticker: "[ملصق]",
};

function parseInbound(m: Any, contacts: Any[], now: number): InboundMessage | null {
  const id = str(m.id);
  if (!id) return null;
  const fromDigits = digitsOnly(str(m.from));
  const bsuid = str(m.from_user_id);
  const phone = fromDigits || (bsuid ? `bsuid:${bsuid}` : "");
  if (!phone) return null;
  const contact =
    contacts.find((c) => digitsOnly(str(c?.wa_id)) === fromDigits && fromDigits) ??
    contacts.find((c) => bsuid && str(c?.user_id) === bsuid) ??
    contacts[0];
  const base = {
    waMessageId: id,
    phone,
    userId: bsuid ?? (fromDigits && digitsOnly(str(contact?.wa_id)) === fromDigits ? str(contact?.user_id) : undefined),
    profileName: str(contact?.profile?.name) ?? str(contact?.profile?.username),
    at: metaTime(m.timestamp, now),
    contextWaMessageId: str(m.context?.id),
    forwarded: m.context?.forwarded === true || m.context?.frequently_forwarded === true ? true : undefined,
  };
  const type = str(m.type) ?? "unknown";
  switch (type) {
    case "text":
      return { ...base, kind: "text", body: str(m.text?.body) ?? "" };
    case "button":
      return {
        ...base,
        kind: "button",
        body: str(m.button?.text) ?? str(m.button?.payload) ?? "",
        buttonPayload: str(m.button?.payload),
      };
    case "interactive": {
      const it = m.interactive ?? {};
      const reply = it.button_reply ?? it.list_reply;
      if (reply) {
        return { ...base, kind: "interactive", body: str(reply.title) ?? "", buttonPayload: str(reply.id) };
      }
      if (it.nfm_reply) {
        const flow = flowResponse(it.nfm_reply.response_json);
        return { ...base, kind: "interactive", body: flow?.body ?? "[رد على نموذج]", flow: flow ?? undefined };
      }
      return { ...base, kind: "interactive", body: "[رد تفاعلي]" };
    }
    case "image":
    case "video":
    case "audio":
    case "voice":
    case "document":
    case "sticker": {
      // A voice note arrives as type "audio" with voice=true.
      const o = m[type] ?? {};
      const mediaType: MediaType = type === "audio" && o.voice === true ? "voice" : (type as MediaType);
      const caption = str(o.caption)?.trim() || undefined;
      const label = MEDIA_LABEL[mediaType];
      return {
        ...base,
        kind: "media",
        body: caption ? `${label} ${caption}` : label,
        media: { type: mediaType, waMediaId: str(o.id), mime: str(o.mime_type)?.split(";")[0].trim(), filename: str(o.filename), caption },
      };
    }
    case "location": {
      const l = m.location ?? {};
      const latitude = Number(l.latitude);
      const longitude = Number(l.longitude);
      const name = str(l.name)?.trim() || undefined;
      const ok = Number.isFinite(latitude) && Number.isFinite(longitude);
      return {
        ...base,
        kind: "other",
        body: name ? `[موقع] ${name}` : "[موقع]",
        location: ok ? { latitude, longitude, name, address: str(l.address)?.trim() || undefined } : undefined,
      };
    }
    case "contacts": {
      const cards = (Array.isArray(m.contacts) ? m.contacts : [])
        .map((c: Any) => ({
          name: str(c?.name?.formatted_name) ?? [str(c?.name?.first_name), str(c?.name?.last_name)].filter(Boolean).join(" "),
          phones: (Array.isArray(c?.phones) ? c.phones : []).map((ph: Any) => str(ph?.phone) ?? str(ph?.wa_id) ?? "").filter(Boolean).slice(0, 5),
        }))
        .filter((c: { name: string; phones: string[] }) => c.name || c.phones.length)
        .slice(0, 10);
      const first = cards[0]?.name;
      return { ...base, kind: "other", body: first ? `[جهة اتصال] ${first}` : "[جهة اتصال]", contacts: cards.length ? cards : undefined };
    }
    case "reaction": {
      // The emoji is left out when the contact takes the reaction off.
      const on = str(m.reaction?.message_id);
      const emoji = str(m.reaction?.emoji)?.trim() ?? "";
      if (!on) return { ...base, kind: "other", body: `[تفاعل ${emoji}]`.replace(" ]", "]") };
      return { ...base, kind: "reaction", body: emoji, contextWaMessageId: on, forwarded: undefined };
    }
    default:
      return { ...base, kind: "other", body: "[رسالة غير مدعومة]" };
  }
}

function parseStatus(s: Any, now: number): StatusEvent | null {
  const id = str(s.id);
  const status = str(s.status);
  if (!id || !status) return null;
  const err = Array.isArray(s.errors) ? s.errors[0] : undefined;
  return {
    eventKey: `${id}|${status.toLowerCase()}|${str(s.timestamp) ?? ""}`,
    waMessageId: id,
    status: status.toLowerCase(),
    at: metaTime(s.timestamp, now),
    recipient: str(s.recipient_id),
    recipientUserId: str(s.recipient_user_id),
    errorCode: str(err?.code),
    errorTitle: str(err?.title),
    errorMessage: str(err?.message),
    errorDetails: str(err?.error_data?.details),
    pricingCategory: str(s.pricing?.category),
    pricingModel: str(s.pricing?.pricing_model),
    pricingType: str(s.pricing?.type),
    billable: typeof s.pricing?.billable === "boolean" ? s.pricing.billable : undefined,
    conversationOriginType: str(s.conversation?.origin?.type),
    metaConversationId: str(s.conversation?.id),
  };
}

function templateRef(v: Any) {
  return {
    templateId: str(v.message_template_id),
    name: str(v.message_template_name),
    language: str(v.message_template_language),
  };
}

const DECISION_AR: Record<string, string> = {
  APPROVED: "تمت الموافقة على اسم العرض",
  REJECTED: "رُفض اسم العرض",
  DEFERRED: "تأجّل قرار اسم العرض",
  PENDING: "اسم العرض قيد المراجعة",
};

function accountSummary(field: string, v: Any): { summary: string; severity: AccountEvent["severity"]; handled: boolean } {
  switch (field) {
    case "phone_number_name_update": {
      const decision = str(v.decision) ?? "?";
      const reason = str(v.rejection_reason);
      const name = str(v.requested_verified_name);
      const text = `${DECISION_AR[decision] ?? `اسم العرض: ${decision}`}${name ? ` (${name})` : ""}${reason && reason !== "NONE" ? ` — السبب: ${reason}` : ""}`;
      return { summary: text, severity: decision === "REJECTED" ? "critical" : decision === "APPROVED" ? "info" : "warning", handled: true };
    }
    case "phone_number_quality_update": {
      const event = str(v.event) ?? "?";
      const limit = str(v.max_daily_conversations_per_business) ?? str(v.current_limit);
      const bad = /DOWNGRADE|FLAG/i.test(event);
      return { summary: `جودة الرقم/الحدود: ${event}${limit ? ` — الحد اليومي: ${limit}` : ""}`, severity: bad ? "warning" : "info", handled: true };
    }
    case "account_update": {
      const event = str(v.event) ?? "?";
      const critical = /RESTRICTION|VIOLATION|DISABLED|DELETED|BAN/i.test(event);
      return { summary: `تحديث الحساب: ${event}`, severity: critical ? "critical" : "info", handled: true };
    }
    case "account_alerts": {
      const a = v.alert_info ?? {};
      const sev = (str(a.alert_severity) ?? "").toUpperCase();
      const desc = str(a.alert_description) ?? str(a.alert_type) ?? "تنبيه";
      return {
        summary: `تنبيه الحساب (${str(a.alert_status) ?? "?"}): ${desc}`,
        severity: sev === "CRITICAL" ? "critical" : sev === "WARNING" ? "warning" : "info",
        handled: true,
      };
    }
    case "business_capability_update": {
      const lim = str(v.max_daily_conversations_per_business) ?? str(v.max_daily_conversation_per_phone);
      return { summary: `تحديث قدرات الحساب${lim ? ` — الحد اليومي: ${lim}` : ""}`, severity: "info", handled: true };
    }
    default:
      return { summary: `حدث غير معالج: ${field}`, severity: "info", handled: false };
  }
}

const TEMPLATE_FIELDS = new Set([
  "message_template_status_update",
  "message_template_quality_update",
  "message_template_components_update",
  "template_category_update",
]);

/** Fields about one phone number: they must name OUR number. */
export const PHONE_SCOPED_FIELDS = new Set(["phone_number_name_update", "phone_number_quality_update"]);

/** Does this body hold a change that is checked against our display phone number? (Only then is it read.) Pure. */
export function needsDisplayPhone(body: unknown): boolean {
  const entries: Any[] = Array.isArray((body as Any)?.entry) ? (body as Any).entry : [];
  return entries.some((e) => Array.isArray(e?.changes) && e.changes.some((c: Any) => PHONE_SCOPED_FIELDS.has(str(c?.field) ?? "")));
}

export type Ours = {
  phoneNumberId: string | undefined;
  wabaId: string | undefined;
  /** Our display phone number (digits), learned from the read-only phone poll; undefined if unknown. */
  displayPhoneNumber?: string | undefined;
};

/** Why a change is dropped, or null to keep it. Pure. */
export function scopeCheck(entryId: string | undefined, field: string, value: Any, ours: Ours): string | null {
  // Every WhatsApp Business Account webhook names the account in entry.id.
  if (!ours.wabaId || entryId !== ours.wabaId) return "otherWaba";
  const phoneId = str(value?.metadata?.phone_number_id);
  if (field === "messages" || field === "user_preferences") {
    if (!ours.phoneNumberId || phoneId !== ours.phoneNumberId) return "otherPhone";
    return null;
  }
  if (phoneId !== undefined && phoneId !== ours.phoneNumberId) return "otherPhone";
  if (PHONE_SCOPED_FIELDS.has(field)) {
    const shown = digitsOnly(str(value?.display_phone_number));
    const mine = digitsOnly(ours.displayPhoneNumber);
    if (!mine || !shown || shown !== mine) return "otherPhone";
  }
  return null;
}

export function parseWebhook(body: unknown, ours: Ours, now: number = Date.now()): ParsedWebhook {
  const out: ParsedWebhook = { messages: [], identities: [], preferences: [], statuses: [], templateEvents: [], accountEvents: [], ignored: 0 };
  const root = (body ?? {}) as Any;
  const entries: Any[] = Array.isArray(root.entry) ? root.entry : [];
  for (const entry of entries) {
    const changes: Any[] = Array.isArray(entry?.changes) ? entry.changes : [];
    const entryAt = metaTime(entry?.time, now);
    const entryTimeRaw = str(entry?.time) ?? "";
    for (const change of changes) {
      const field = str(change?.field) ?? "unknown";
      const value: Any = change?.value ?? {};
      if (scopeCheck(str(entry?.id), field, value, ours)) {
        out.ignored++;
        continue;
      }
      const eventKey = `${field}|${entryTimeRaw}|${stableHash(JSON.stringify(value))}`;

      if (field === "user_preferences") {
        for (const p of Array.isArray(value.user_preferences) ? value.user_preferences : []) {
          if (p?.category !== "marketing_messages" || !["stop", "resume"].includes(p.value)) continue;
          const userId = str(p.user_id);
          const phone = digitsOnly(str(p.wa_id)) || (userId ? "bsuid:" + userId : "");
          if (phone) out.preferences.push({ phone, userId, stopped: p.value === "stop", at: metaTime(p.timestamp, entryAt) });
        }
        out.accountEvents.push({ eventKey, field, at: entryAt, raw: rawJson(value), summary: "تحديث تفضيلات الرسائل التسويقية", severity: "info", handled: true });
        continue;
      }
      if (field === "messages") {
        const contacts: Any[] = Array.isArray(value.contacts) ? value.contacts : [];
        for (const m of Array.isArray(value.messages) ? value.messages : []) {
          if (m?.type === "system" && ["user_changed_number", "user_changed_user_id"].includes(m.system?.type)) {
            const userId = str(m.system.user_id);
            if (userId) out.identities.push({ phone: digitsOnly(str(m.system.wa_id)) || undefined, userId, previous: str(m.system.previous_user_id), at: metaTime(m.timestamp, now) });
            continue;
          }
          const p = parseInbound(m, contacts, now);
          if (p) out.messages.push(p);
        }
        for (const s of Array.isArray(value.statuses) ? value.statuses : []) {
          const p = parseStatus(s, now);
          if (p) {
            p.recipientUserId ??= str(contacts.find(c => p.recipient && c.wa_id === p.recipient)?.user_id);
            out.statuses.push(p);
          }
        }
        continue;
      }

      if (TEMPLATE_FIELDS.has(field)) {
        const ref = templateRef(value);
        const raw = rawJson(value);
        if (field === "message_template_status_update") {
          const detail = [str(value.other_info?.title), str(value.rejection_info?.reason), str(value.rejection_info?.recommendation)]
            .filter(Boolean)
            .join(" — ");
          out.templateEvents.push({
            eventKey,
            type: "status",
            ...ref,
            event: (str(value.event) ?? "UNKNOWN").toUpperCase(),
            reason: str(value.reason),
            category: str(value.message_template_category),
            detail: detail || undefined,
            at: entryAt,
            raw,
          });
        } else if (field === "message_template_quality_update") {
          out.templateEvents.push({
            eventKey,
            type: "quality",
            ...ref,
            previous: str(value.previous_quality_score),
            next: str(value.new_quality_score) ?? "UNKNOWN",
            at: entryAt,
            raw,
          });
        } else if (field === "message_template_components_update") {
          out.templateEvents.push({
            eventKey,
            type: "components",
            ...ref,
            bodyText: str(value.message_template_element),
            hasOtherButtons: Array.isArray(value.message_template_buttons) && value.message_template_buttons.length > 0,
            at: entryAt,
            raw,
          });
        } else {
          out.templateEvents.push({
            eventKey,
            type: "category",
            ...ref,
            previous: str(value.previous_category),
            next: str(value.new_category) ?? "UNKNOWN",
            correct: str(value.correct_category),
            effectiveAt: value.category_update_timestamp !== undefined ? metaTime(value.category_update_timestamp, now) : undefined,
            at: entryAt,
            raw,
          });
        }
        continue;
      }

      const s = accountSummary(field, value);
      out.accountEvents.push({ eventKey, field, at: entryAt, raw: rawJson(value), ...s });
    }
  }
  return out;
}
