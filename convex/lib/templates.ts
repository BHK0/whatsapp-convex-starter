// Pure helpers for WhatsApp message templates (Graph API v25.0, positional parameters).
// Docs: https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview
//       https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components

export type ButtonAction = string;
export type ButtonType = "QUICK_REPLY" | "URL" | "PHONE_NUMBER" | "COPY_CODE" | "FLOW";
export type TemplateButton = { text: string; action: ButtonAction; type?: ButtonType; url?: string; phone?: string; code?: string; flowId?: string; flowScreen?: string };
export type TemplateCard = { text: string; button: string; url: string; storageId: string; mediaId?: string; uploadedAt?: number };
/**
 * Add body variables here. Use stable, unique ASCII identifiers, Arabic labels
 * and non-sensitive sample values for Meta's review and the editor preview.
 * `{{1}}` is the display name. Dynamic URLs use contact.fields.linkCode.
 */
export const CONTACT_FIELDS: Record<string, { label: string; ar: string; en: string }> = {
  reference: { label: "المرجع", ar: "AB123", en: "AB123" },
  date: { label: "التاريخ", ar: "24 ديسمبر", en: "24 December" },
};
export type TemplateContact = { fields?: Record<string, string> } | null;
export type HeaderFormat = "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION";
export type TemplateLocation = { latitude: number; longitude: number; name?: string; address?: string };
export type TemplateHeader = {
  format: HeaderFormat;
  text?: string;
  storageId?: string;
  mime?: string;
  filename?: string;
  size?: number;
  location?: TemplateLocation;
};
export type TemplateLike = {
  name: string;
  language: string;
  metaCategory: "MARKETING" | "UTILITY";
  bodyText: string;
  exampleName: string;
  buttons: TemplateButton[];
  header?: TemplateHeader;
  footer?: string;
  cards?: TemplateCard[];
  ttlSeconds?: number;
};

export const NAME_PLACEHOLDER = "{{1}}";
/** Editor choices and server allowlist. Use the language codes from your WhatsApp account. */
export const TEMPLATE_LANGUAGES = {
  ar: "العربية",
  en: "English",
  en_US: "English (US)",
  en_GB: "English (UK)",
};

export function exampleContact(t: { language?: string }): TemplateContact {
  const language = t.language?.startsWith("en") ? "en" : "ar";
  const fields = Object.fromEntries(Object.entries(CONTACT_FIELDS).map(([key, field]) => [key, field[language]]));
  return { fields: { ...fields, linkCode: "example123" } };
}

// Local tokens are descriptive. The order of first appearance determines Meta's consecutive parameters.
const tokenPattern = /\{\{(1|[a-zA-Z_]\w*)\}\}/g;
function orderedKeys(text: string) {
  return [...new Set(Array.from(text.matchAll(tokenPattern), (m) => m[1]))];
}
function unknownKey(text: string) {
  return orderedKeys(text).some((key) => key !== "1" && !Object.hasOwn(CONTACT_FIELDS, key));
}
export function positionalBody(text: string) {
  const keys = orderedKeys(text);
  return text.replace(tokenPattern, (_, key) => `{{${keys.indexOf(key) + 1}}}`);
}
/** Never infer the meaning of a parameter added by a remote edit. */
export function restoreBody(text: string, previous: string): string | null {
  const keys = orderedKeys(previous);
  const restored = text.replace(/\{\{([1-9]\d*)\}\}/g, (_, n) => `{{${keys[Number(n) - 1] ?? "?"}}}`);
  if (unknownKey(restored) || /[{}]/.test(restored.replace(tokenPattern, "")) || positionalBody(restored) !== text) return null;
  return restored;
}

export function personalize(t: Pick<TemplateLike, "bodyText" | "buttons" | "header">, greetingName: string, contact?: TemplateContact) {
  const keys = orderedKeys(t.bodyText);
  const missing = new Set<string>();
  const values = keys.map((key) => {
    if (key !== "1" && !Object.hasOwn(CONTACT_FIELDS, key)) {
      missing.add(key);
      return "";
    }
    const value = key === "1" ? greetingName : contact?.fields?.[key]?.trim() ?? "";
    if (!value.trim()) missing.add(key === "1" ? "اسم المستلم" : CONTACT_FIELDS[key].label);
    return value;
  });
  if (usesName(t.header?.text ?? "") && !greetingName.trim()) missing.add("اسم المستلم");
  const body = t.bodyText.replace(tokenPattern, (token, key) => values[keys.indexOf(key)] || token);
  const dynamic = t.buttons.some((b) => b.type === "URL" && b.url?.endsWith(NAME_PLACEHOLDER));
  const urlSuffix = dynamic ? contact?.fields?.linkCode?.trim() ?? "" : "";
  if (dynamic && !urlSuffix) missing.add("رمز الرابط");
  const urls = t.buttons.flatMap((b) => b.type === "URL" && b.url ? [b.url.replace(NAME_PLACEHOLDER, () => urlSuffix || NAME_PLACEHOLDER)] : []);
  if (urls.some((url) => url.length > 2000)) missing.add("رابط لا يتجاوز 2000 حرف");
  return { body, values, urlSuffix, urls, missing: [...missing] };
}

/** Meta's limits (templates/components). */
export const MAX_BUTTONS = 10;
export const MAX_URL_BUTTONS = 2;
export const HEADER_TEXT_MAX = 60;
export const FOOTER_MAX = 60;
/** What a header file may be. Meta allows larger documents; the cap keeps a submit's upload within an action's memory. */
export const HEADER_MEDIA: Record<"IMAGE" | "VIDEO" | "DOCUMENT", { mimes: string[]; maxBytes: number }> = {
  IMAGE: { mimes: ["image/jpeg", "image/png"], maxBytes: 5 * 1024 * 1024 },
  VIDEO: { mimes: ["video/mp4", "video/3gpp"], maxBytes: 16 * 1024 * 1024 },
  DOCUMENT: { mimes: ["application/pdf"], maxBytes: 20 * 1024 * 1024 },
};

export const buttonType = (b: Pick<TemplateButton, "type">): ButtonType => b.type ?? "QUICK_REPLY";
export const isQuickReply = (b: Pick<TemplateButton, "type">) => buttonType(b) === "QUICK_REPLY";
export const isMediaHeader = (h: TemplateHeader | undefined): h is TemplateHeader & { format: "IMAGE" | "VIDEO" | "DOCUMENT" } =>
  !!h && (h.format === "IMAGE" || h.format === "VIDEO" || h.format === "DOCUMENT");

/** Quick replies first, then the other buttons, each group in its own order (Meta wants each group together). Pure. */
export function orderButtons<B extends Pick<TemplateButton, "type">>(buttons: B[]): B[] {
  return [...buttons.filter(isQuickReply), ...buttons.filter((b) => !isQuickReply(b))];
}

/** A button as stored: trimmed, only the fields its kind uses, and no action unless it is a quick reply. Pure. */
export function cleanButton(b: TemplateButton): TemplateButton {
  const type = buttonType(b);
  if (type === "QUICK_REPLY") return { text: b.text.trim(), action: b.action.trim() || "none" };
  const out: TemplateButton = { text: b.text.trim(), action: "none", type };
  if (type === "URL") out.url = (b.url ?? "").trim();
  if (type === "PHONE_NUMBER") out.phone = normalizeButtonPhone(b.phone ?? "");
  if (type === "COPY_CODE") out.code = (b.code ?? "").trim();
  if (type === "FLOW") {
    out.flowId = b.flowId?.trim();
    out.flowScreen = b.flowScreen?.trim() || undefined;
  }
  return out;
}

/** "+966 50 123 4567" -> "+966501234567". Pure. */
export function normalizeButtonPhone(raw: string): string {
  const digits = raw.replace(/[^\d]/g, "");
  return digits ? `+${digits}` : "";
}

export function payloadForButton(action: ButtonAction, index: number): string {
  return action && action !== "none" ? action : `BUTTON_${index}`;
}

/** Keep fallback IDs distinct from custom actions, including after an import. */
export function actionError(buttons: TemplateButton[]): string | undefined {
  const payloads = buttons.flatMap((b, i) => isQuickReply(b) ? [payloadForButton(b.action, i)] : []);
  if (payloads.some((a) => a.trim() !== a || a.length > 128 || /[\u0000-\u001f\u007f]/.test(a))) {
    return "معرّف الإجراء حتى 128 حرفًا دون مسافات في البداية أو النهاية";
  }
  if (new Set(payloads).size !== payloads.length) return "اكتب معرّفًا مختلفًا لكل زر";
}

const chars = (s: string) => [...s].length;

/** Problems with a template draft, as Arabic messages. Empty array = valid. */
export function validateTemplate(t: TemplateLike): string[] {
  const errors: string[] = [];
  if (!/^[a-z0-9_]{1,512}$/.test(t.name)) {
    errors.push("اسم القالب يجب أن يكون بحروف إنجليزية صغيرة وأرقام وشرطة سفلية فقط");
  }
  const body = t.bodyText;
  if (!body.trim()) errors.push("نص الرسالة فارغ");
  if (body.length > 1024) errors.push("نص الرسالة أطول من 1024 حرفاً");
  if (unknownKey(body) || /[{}]/.test(body.replace(tokenPattern, ""))) errors.push("اختر متغيّرات الرسالة من قائمة الإدراج");
  if (/^\{\{|\}\}$/.test(body.trim())) errors.push("لا يمكن أن يبدأ النص أو ينتهي بمتغيّر");
  if (/\}\}\s*\{\{/.test(body)) errors.push("افصل بين المتغيّرات بنص");
  if ((usesName(body) || usesName(t.header?.text ?? "")) && !t.exampleName.trim()) errors.push("اكتب اسماً مثالاً لاسم المستلم");
  if (!Object.hasOwn(TEMPLATE_LANGUAGES, t.language)) errors.push("لغة القالب غير مدعومة");
  if (t.ttlSeconds !== undefined) {
    const [min, max] = t.metaCategory === "MARKETING" ? [43200, 2592000] : [30, 43200];
    if (!Number.isInteger(t.ttlSeconds) || t.ttlSeconds < min || t.ttlSeconds > max) errors.push(`مدة التسليم بين ${min} و${max} ثانية`);
  }
  if (t.cards?.length) {
    if (t.metaCategory !== "MARKETING" || t.header || t.footer || t.buttons.length) errors.push("البطاقات لقالب تسويقي بنص فقط، دون عنوان أو تذييل أو أزرار خارج البطاقات");
    if (t.cards.length < 2 || t.cards.length > 10) errors.push("أضف من بطاقتين إلى عشر بطاقات");
    for (const card of t.cards) {
      if (!card.storageId || !card.text.trim() || !card.button.trim() || !/^https:\/\/[^\s/]+\.[^\s]+$/i.test(card.url)) errors.push("أكمل الصورة والنص والزر والرابط لكل بطاقة");
      if (chars(card.text) > 160 || chars(card.button) > 25 || card.url.length > 2000 || /[{}]/.test(card.text + card.button + card.url)) errors.push("لكل بطاقة 160 حرفًا للنص و25 للزر ورابط ثابت بلا متغيّرات");
    }
  }

  errors.push(...validateHeader(t.header));

  if (t.footer !== undefined) {
    if (!t.footer.trim()) errors.push("التذييل فارغ؛ اكتبه أو احذفه");
    if (chars(t.footer) > FOOTER_MAX) errors.push(`التذييل أطول من ${FOOTER_MAX} حرفاً`);
    if (/\{\{|\n/.test(t.footer)) errors.push("التذييل سطر واحد بلا متغيّرات");
  }

  const kinds = t.buttons.map(buttonType);
  const count = (k: ButtonType) => kinds.filter((x) => x === k).length;
  if (t.buttons.length > MAX_BUTTONS) errors.push(`الحد الأقصى ${MAX_BUTTONS} أزرار`);
  if (count("URL") > MAX_URL_BUTTONS) errors.push("الحد الأقصى زرّا رابط");
  if (count("PHONE_NUMBER") > 1) errors.push("زر اتصال واحد فقط");
  if (count("COPY_CODE") > 1) errors.push("زر نسخ رمز واحد فقط");
  if (count("FLOW") > 1) errors.push("زر نموذج واحد فقط");
  if (count("COPY_CODE") > 0 && t.metaCategory !== "MARKETING") errors.push("زر نسخ الرمز للقوالب التسويقية فقط (شرط من واتساب)");
  // Meta keeps the quick replies together: never a quick reply between two other buttons.
  const quick = kinds.flatMap((k, i) => (k === "QUICK_REPLY" ? [i] : []));
  if (quick.length && quick[quick.length - 1] - quick[0] + 1 !== quick.length) errors.push("أزرار الرد السريع تأتي معاً");
  t.buttons.forEach((b) => {
    const type = buttonType(b);
    if (type === "COPY_CODE") {
      const code = (b.code ?? "").trim();
      if (!code) errors.push("اكتب الرمز الذي ينسخه المستلم");
      else if (!/^[A-Za-z0-9]{1,20}$/.test(code)) errors.push("الرمز حروف إنجليزية وأرقام فقط، حتى 20");
      return;
    }
    if (!b.text.trim()) errors.push("نص الزر فارغ");
    if (chars(b.text) > 25) errors.push(`نص الزر "${b.text}" أطول من 25 حرفاً`);
    if (type !== "QUICK_REPLY" && b.action !== "none") errors.push("معرّف الإجراء لأزرار الرد السريع فقط");
    if (type === "URL") {
      const url = (b.url ?? "").trim();
      if (!/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(url)) errors.push(`رابط الزر "${b.text}" غير صحيح؛ يبدأ بـ https://`);
      else if (url.length > 2000) errors.push("الرابط أطول من 2000 حرف");
      else if (/[{}]/.test(url) && !/^https:\/\/[^\s/{}]+\/[^\s{}]*\{\{1\}\}$/i.test(url)) errors.push("ضع رمز الرابط مرة واحدة في نهاية رابط آمن بعد اسم النطاق");
    }
    if (type === "FLOW") {
      if (!/^\d{1,32}$/.test(b.flowId ?? "")) errors.push("اكتب معرّف نموذج واتساب المنشور");
      if (b.flowScreen && !/^[A-Za-z_]{1,80}$/.test(b.flowScreen)) errors.push("معرّف الشاشة حروف إنجليزية وشرطة سفلية فقط");
    }
    if (type === "PHONE_NUMBER") {
      const digits = (b.phone ?? "").replace(/\D/g, "");
      if (digits.length < 8 || digits.length > 20) errors.push(`رقم الزر "${b.text}" غير صحيح؛ اكتبه مع رمز الدولة`);
    }
  });
  const invalidAction = actionError(t.buttons);
  if (invalidAction) errors.push(invalidAction);
  const texts = t.buttons.filter((b) => buttonType(b) !== "COPY_CODE").map((b) => b.text.trim());
  if (new Set(texts).size !== texts.length) errors.push("نصوص الأزرار يجب أن تختلف");
  return [...new Set(errors)];
}

function validateHeader(h: TemplateHeader | undefined): string[] {
  if (!h) return [];
  const errors: string[] = [];
  if (h.format === "TEXT") {
    const text = h.text ?? "";
    if (!text.trim()) errors.push("نص العنوان فارغ؛ اكتبه أو اختر «بدون»");
    if (chars(text) > HEADER_TEXT_MAX) errors.push(`نص العنوان أطول من ${HEADER_TEXT_MAX} حرفاً`);
    if (/\n/.test(text)) errors.push("العنوان سطر واحد");
    const vars = text.match(/\{\{[^}]*\}\}/g) ?? [];
    if (vars.some((x) => x !== NAME_PLACEHOLDER) || vars.length > 1) errors.push("العنوان يقبل اسم المستلم مرة واحدة فقط");
  } else if (isMediaHeader(h)) {
    const rule = HEADER_MEDIA[h.format];
    if (!h.storageId) errors.push(h.format === "IMAGE" ? "اختر صورة العنوان" : h.format === "VIDEO" ? "اختر فيديو العنوان" : "اختر ملف العنوان");
    else if (h.mime && !rule.mimes.includes(h.mime)) {
      errors.push(h.format === "IMAGE" ? "الصورة JPG أو PNG فقط" : h.format === "VIDEO" ? "الفيديو MP4 فقط" : "الملف PDF فقط");
    } else if (h.size !== undefined && h.size > rule.maxBytes) {
      errors.push(`الملف أكبر من ${Math.round(rule.maxBytes / 1024 / 1024)} م.ب`);
    }
  } else if (h.format === "LOCATION") {
    const l = h.location;
    if (!l || !Number.isFinite(l.latitude) || !Number.isFinite(l.longitude) || Math.abs(l.latitude) > 90 || Math.abs(l.longitude) > 180) {
      errors.push("حدّد الموقع (خط العرض وخط الطول)");
    }
  }
  return errors;
}

export function usesName(text: string): boolean {
  return text.includes(NAME_PLACEHOLDER);
}

/** The text the contact sees. */
export function renderBody(bodyText: string, greetingName: string): string {
  return bodyText.split(NAME_PLACEHOLDER).join(greetingName);
}

/** POST /{waba-id}/message_templates body. A media header needs Meta's upload handle of its example file. */
export function buildCreatePayload(t: TemplateLike, opts: { headerHandle?: string; cardHandles?: string[] } = {}): Record<string, unknown> {
  const components: Record<string, unknown>[] = [];
  const h = t.header;
  if (h?.format === "TEXT") {
    const header: Record<string, unknown> = { type: "HEADER", format: "TEXT", text: h.text ?? "" };
    if (usesName(h.text ?? "")) header.example = { header_text: [t.exampleName] };
    components.push(header);
  } else if (isMediaHeader(h)) {
    if (!opts.headerHandle) throw new Error("media header needs an upload handle");
    components.push({ type: "HEADER", format: h.format, example: { header_handle: [opts.headerHandle] } });
  } else if (h?.format === "LOCATION") {
    components.push({ type: "HEADER", format: "LOCATION" });
  }
  const body: Record<string, unknown> = { type: "BODY", text: positionalBody(t.bodyText) };
  const sample = personalize(t, t.exampleName, exampleContact(t));
  if (sample.values.length) body.example = { body_text: [sample.values] };
  components.push(body);
  if (t.footer?.trim()) components.push({ type: "FOOTER", text: t.footer.trim() });
  if (t.buttons.length > 0) {
    components.push({
      type: "BUTTONS",
      buttons: t.buttons.map((b) => {
        const type = buttonType(b);
        if (type === "URL") return { type, text: b.text, url: b.url, ...(b.url?.endsWith(NAME_PLACEHOLDER) ? { example: [b.url.replace(NAME_PLACEHOLDER, sample.urlSuffix)] } : {}) };
        if (type === "FLOW") return { type, text: b.text, flow_id: b.flowId, ...(b.flowScreen ? { flow_action: "navigate", navigate_screen: b.flowScreen } : {}) };
        if (type === "PHONE_NUMBER") return { type, text: b.text, phone_number: b.phone };
        if (type === "COPY_CODE") return { type, example: b.code };
        return { type: "QUICK_REPLY", text: b.text };
      }),
    });
  }
  if (t.cards?.length) {
    components.push({ type: "CAROUSEL", cards: t.cards.map((c, i) => {
      const handle = opts.cardHandles?.[i];
      if (!handle) throw new Error("missing carousel image handle");
      return { components: [
        { type: "HEADER", format: "IMAGE", example: { header_handle: [handle] } },
        { type: "BODY", text: c.text },
        { type: "BUTTONS", buttons: [{ type: "URL", text: c.button, url: c.url }] },
      ] };
    }) });
  }
  return {
    ...(t.ttlSeconds === undefined ? {} : { message_send_ttl_seconds: t.ttlSeconds }),
    name: t.name,
    language: t.language,
    category: t.metaCategory,
    parameter_format: "positional",
    components,
  };
}

/** Request body for sending a template message (used only by whatsapp/send.ts). `headerLink` = our stored header file. */
export function buildTemplateSendPayload(
  t: Pick<TemplateLike, "name" | "language" | "bodyText" | "buttons" | "header" | "cards">,
  to: string,
  greetingName: string,
  headerLink?: string,
  opts: { contact?: TemplateContact; flowToken?: string } = {},
): Record<string, unknown> {
  const components: Record<string, unknown>[] = [];
  const h = t.header;
  if (h?.format === "TEXT" && usesName(h.text ?? "")) {
    components.push({ type: "header", parameters: [{ type: "text", text: greetingName }] });
  } else if (isMediaHeader(h)) {
    if (!headerLink) throw new Error("media header needs its link");
    const kind = h.format.toLowerCase() as "image" | "video" | "document";
    const media: Record<string, unknown> = { link: headerLink };
    if (kind === "document" && h.filename) media.filename = h.filename;
    components.push({ type: "header", parameters: [{ type: kind, [kind]: media }] });
  } else if (h?.format === "LOCATION" && h.location) {
    const l = h.location;
    const location: Record<string, unknown> = { latitude: l.latitude, longitude: l.longitude };
    if (l.name) location.name = l.name;
    if (l.address) location.address = l.address;
    components.push({ type: "header", parameters: [{ type: "location", location }] });
  }
  const personal = personalize(t, greetingName, opts.contact);
  if (personal.missing.length) throw new Error(`بيانات ناقصة: ${personal.missing.join("، ")}`);
  if (personal.values.length) {
    components.push({ type: "body", parameters: personal.values.map((text) => ({ type: "text", text })) });
  }
  t.buttons.forEach((b, i) => {
    const type = buttonType(b);
    if (type === "QUICK_REPLY") {
      components.push({
        type: "button",
        sub_type: "quick_reply",
        index: String(i),
        parameters: [{ type: "payload", payload: payloadForButton(b.action, i) }],
      });
    } else if (type === "URL" && b.url?.endsWith(NAME_PLACEHOLDER)) {
      components.push({ type: "button", sub_type: "url", index: String(i), parameters: [{ type: "text", text: personal.urlSuffix }] });
    } else if (type === "FLOW") {
      if (!opts.flowToken) throw new Error("Flow token missing");
      components.push({ type: "button", sub_type: "flow", index: String(i), parameters: [{ type: "action", action: { flow_token: opts.flowToken } }] });
    } else if (type === "COPY_CODE") {
      components.push({
        type: "button",
        sub_type: "copy_code",
        index: String(i),
        parameters: [{ type: "coupon_code", coupon_code: b.code ?? "" }],
      });
    }
    // A static URL or a phone button takes no parameters.
  });
  if (t.cards?.length) {
    components.push({ type: "carousel", cards: t.cards.map((c, card_index) => {
      if (!c.mediaId) throw new Error("missing carousel image ID");
      return { card_index, components: [{ type: "header", parameters: [{ type: "image", image: { id: c.mediaId } }] }] };
    }) });
  }
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template: { name: t.name, language: { code: t.language }, components },
  };
}

export function buildTextSendPayload(to: string, text: string, replyTo?: string, previewUrl = false): Record<string, unknown> {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    // a reply: WhatsApp shows the quoted message above the text
    ...(replyTo ? { context: { message_id: replyTo } } : {}),
    type: "text",
    text: { preview_url: previewUrl && /https?:\/\/\S+/i.test(text), body: text },
  };
}

/** An emoji on a message the contact sent; an empty emoji takes ours off again. */
export function buildReactionSendPayload(to: string, targetWaMessageId: string, emoji: string): Record<string, unknown> {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "reaction",
    reaction: { message_id: targetWaMessageId, emoji },
  };
}

/** Is this text one emoji (with its modifiers), as a reaction must be? Pure. */
export function isSingleEmoji(text: string): boolean {
  if (!text || text.length > 24 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(text)) return false;
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const parts = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)];
    if (parts.length !== 1) return false;
  }
  // no letters, digits or spaces riding along
  return !/[\p{L}\s]/u.test(text) && !/^[0-9#*]+$/.test(text);
}

export type TemplateStatus = "draft" | "PENDING" | "APPROVED" | "REJECTED" | "PAUSED" | "DISABLED";

/**
 * Map a status string from Meta (GET status field, or the `event` of a
 * message_template_status_update webhook) to our status. Unknown or
 * informational values keep the current status (the raw value is stored separately).
 */
export function mapMetaTemplateStatus(raw: string, current: TemplateStatus): TemplateStatus {
  switch (raw.toUpperCase()) {
    case "APPROVED":
    case "REINSTATED":
      return "APPROVED";
    case "PENDING":
    case "IN_APPEAL":
      return "PENDING";
    case "REJECTED":
      return "REJECTED";
    case "PAUSED":
      return "PAUSED";
    case "DISABLED":
    case "DELETED":
    case "PENDING_DELETION":
    case "ARCHIVED":
      return "DISABLED";
    case "UNARCHIVED": // restored to its previous status; a refresh will tell
    case "FLAGGED": // still sendable, at risk
    case "LOCKED":
    case "LIMIT_EXCEEDED":
    default:
      return current;
  }
}

/**
 * Ordered quick-reply labels from Meta's `components`. [] = no buttons. null = could not be read, or
 * Meta has buttons we do not support (URL, phone...): callers treat null as a difference. Pure.
 */
export function parseQuickReplies(components: unknown): string[] | null {
  if (!Array.isArray(components)) return null;
  const blocks = components.filter((c) => String((c as { type?: unknown })?.type ?? "").toUpperCase() === "BUTTONS");
  const labels: string[] = [];
  for (const b of blocks) {
    const buttons = (b as { buttons?: unknown }).buttons;
    if (!Array.isArray(buttons)) return null;
    for (const x of buttons) {
      const type = String((x as { type?: unknown })?.type ?? "").toUpperCase();
      const text = (x as { text?: unknown })?.text;
      if (type !== "QUICK_REPLY" || typeof text !== "string" || !text.trim()) return null;
      labels.push(text.trim());
    }
  }
  return labels;
}

export const RATE_LIMIT_CODES = new Set(["130429", "131056"]);
