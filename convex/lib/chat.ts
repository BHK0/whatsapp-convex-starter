import { v } from "convex/values";

// These are the only non-template shapes an operator may construct. The client
// never supplies a Graph payload, a recipient, a reply ID or a Flow token.
export const vChat = v.union(
  v.object({
    kind: v.literal("location"),
    latitude: v.number(),
    longitude: v.number(),
    name: v.optional(v.string()),
    address: v.optional(v.string()),
  }),
  v.object({ kind: v.literal("contact"), name: v.string(), phone: v.string() }),
  v.object({ kind: v.literal("buttons"), text: v.string(), choices: v.array(v.string()) }),
  v.object({ kind: v.literal("list"), text: v.string(), choices: v.array(v.string()), label: v.string() }),
  v.object({ kind: v.literal("url"), text: v.string(), url: v.string(), label: v.string() }),
  v.object({ kind: v.literal("flow"), text: v.string(), flowId: v.string(), screen: v.optional(v.string()), label: v.string() }),
  v.object({ kind: v.literal("requestLocation"), text: v.string() }),
  v.object({ kind: v.literal("requestPhone"), text: v.string() }),
);
export type ChatContent = typeof vChat.type;

export function chatError(chat: ChatContent): string | null {
  if (chat.kind === "location") {
    if (!(Math.abs(chat.latitude) <= 90 && Math.abs(chat.longitude) <= 180)) return "تحقّق من إحداثيات الموقع";
    if ((chat.name?.length ?? 0) > 100 || (chat.address?.length ?? 0) > 300) return "اسم المكان أو عنوانه طويل جدًا";
    if (chat.address && !chat.name?.trim()) return "اكتب اسم المكان مع العنوان";
    return null;
  }
  if (chat.kind === "contact") {
    if (!chat.name.trim() || chat.name.length > 100) return "اكتب اسم جهة الاتصال";
    if (!/^\+[1-9]\d{6,14}$/.test(chat.phone)) return "اكتب رقم الجوال مع مفتاح الدولة";
    return null;
  }
  const limit = chat.kind === "list" ? 4096 : 1024;
  if (!chat.text.trim() || chat.text.length > limit) return "اكتب رسالة حتى " + limit + " حرفًا";
  if ("choices" in chat) {
    const max = chat.kind === "buttons" ? 3 : 10;
    const length = chat.kind === "buttons" ? 20 : 24;
    if (!chat.choices.length || chat.choices.length > max) return "اختر من خيار واحد إلى " + max + " خيارات";
    if (chat.choices.some((s) => !s.trim() || s.length > length || /[\r\n]/.test(s))) return "اكتب كل خيار في " + length + " حرفًا أو أقل";
    if (new Set(chat.choices.map((s) => s.trim().toLowerCase())).size !== chat.choices.length) return "يجب أن تكون الخيارات مختلفة";
  }
  if ("label" in chat && (!chat.label.trim() || chat.label.length > (chat.kind === "flow" ? 30 : 20))) return "تحقّق من نص الزر";
  if (chat.kind === "url") {
    try {
      const url = new URL(chat.url);
      if (url.protocol !== "https:" || url.username || url.password || chat.url.length > 2048) return "أدخل رابطًا آمنًا يبدأ بـ https://";
    } catch {
      return "الرابط غير صالح";
    }
  }
  if (chat.kind === "flow") {
    if (!/^\d{1,32}$/.test(chat.flowId)) return "أدخل معرّف النموذج المنشور في واتساب";
    if (chat.screen !== undefined && !/^[A-Za-z_]{1,80}$/.test(chat.screen)) return "معرّف الشاشة يقبل الحروف الإنجليزية والشرطة السفلية فقط";
    if (/\p{Extended_Pictographic}/u.test(chat.label)) return "زر النموذج لا يقبل الرموز التعبيرية";
  }
  return null;
}

/** Display the same card locally as the one we send. The conversation preview
 * stays compact even for a list with ten rows. */
export function showChat(chat: ChatContent) {
  if (chat.kind === "location") {
    const { kind: _, ...location } = chat;
    return { body: ("[موقع] " + (chat.name || chat.address || "")).trim(), location };
  }
  if (chat.kind === "contact") {
    return { body: "[جهة اتصال] " + chat.name, contacts: [{ name: chat.name, phones: [chat.phone] }] };
  }
  const buttons = "choices" in chat ? chat.choices : ["label" in chat ? chat.label : chat.kind === "requestPhone" ? "مشاركة رقم الهاتف" : "إرسال الموقع"];
  const buttonTypes = chat.kind === "url" ? ["URL" as const] : chat.kind === "flow" ? ["FLOW" as const] : undefined;
  return { body: chat.text, buttons, buttonTypes };
}

function interactive(chat: Exclude<ChatContent, { kind: "location" | "contact" }>, messageId: string) {
  const body = { text: chat.text };
  const choice = (title: string, i: number) => ({ title, id: "chat:" + messageId + ":" + i });
  switch (chat.kind) {
    case "buttons":
      return { type: "button", body, action: { buttons: chat.choices.map((s, i) => ({ type: "reply", reply: choice(s, i) })) } };
    case "list":
      return { type: "list", body, action: { button: chat.label, sections: [{ title: chat.label, rows: chat.choices.map(choice) }] } };
    case "url":
      return { type: "cta_url", body, action: { name: "cta_url", parameters: { display_text: chat.label, url: chat.url } } };
    case "requestLocation":
      return { type: "location_request_message", body, action: { name: "send_location" } };
    case "requestPhone":
      return { type: "request_contact_info", body, action: { name: "request_contact_info" } };
    case "flow":
      return {
        type: "flow",
        body,
        action: {
          name: "flow",
          parameters: {
            flow_message_version: "3",
            flow_id: chat.flowId,
            flow_cta: chat.label,
            flow_token: messageId,
            flow_action: "navigate",
            ...(chat.screen ? { flow_action_payload: { screen: chat.screen } } : {}),
          },
        },
      };
  }
}

export function buildChatPayload(to: string, chat: ChatContent, messageId: string, replyTo?: string): Record<string, unknown> {
  const base = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    ...(replyTo ? { context: { message_id: replyTo } } : {}),
  };
  if (chat.kind === "location") {
    const { kind: _, ...location } = chat;
    return { ...base, type: "location", location };
  }
  if (chat.kind === "contact") {
    return {
      ...base,
      type: "contacts",
      contacts: [{ name: { formatted_name: chat.name, first_name: chat.name }, phones: [{ phone: chat.phone, type: "CELL" }] }],
    };
  }
  return { ...base, type: "interactive", interactive: interactive(chat, messageId) };
}
