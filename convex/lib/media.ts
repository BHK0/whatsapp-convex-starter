// What WhatsApp accepts for a file we send, and how it is sent. Pure (used by the server and the screens).
export type SpecialMedia = "voice" | "sticker";
export type OutMediaType = "image" | "video" | "audio" | "document" | SpecialMedia;

const MB = 1024 * 1024;
export const MEDIA_LIMIT_BYTES: Record<OutMediaType, number> = {
  image: 5 * MB, video: 16 * MB, audio: 16 * MB, document: 100 * MB, voice: 16 * MB, sticker: 500 * 1024,
};

const IMAGE = new Set(["image/jpeg", "image/png"]);
const VIDEO = new Set(["video/mp4", "video/3gpp"]);
const AUDIO = new Set(["audio/aac", "audio/mp4", "audio/mpeg", "audio/amr", "audio/ogg"]);

export const MEDIA_TYPE_LABEL: Record<string, string> = {
  image: "[صورة]",
  video: "[فيديو]",
  audio: "[مقطع صوتي]",
  voice: "[رسالة صوتية]",
  document: "[مستند]",
  sticker: "[ملصق]",
};

/**
 * How a file is sent. A picture, video or sound WhatsApp can show goes as such; anything else,
 * or one over its size limit, goes as a document (WhatsApp shows it as a file to open).
 */
export function classifyUpload(mimeRaw: string | undefined | null, size: number, as?: SpecialMedia): { ok: true; type: OutMediaType } | { ok: false; reason: string } {
  const mime = (mimeRaw ?? "").split(";")[0].trim().toLowerCase();
  if (!(size > 0)) return { ok: false, reason: "الملف فارغ" };
  if (as === "sticker") return mime === "image/webp" && size <= MEDIA_LIMIT_BYTES.sticker
    ? { ok: true, type: as } : { ok: false, reason: "اختر ملصق WebP حتى 100 كيلوبايت للثابت أو 500 للمتحرّك" };
  if (as === "voice") return mime === "audio/ogg" && size <= MEDIA_LIMIT_BYTES.voice
    ? { ok: true, type: as } : { ok: false, reason: "التسجيل الصوتي يجب أن يكون بصيغة Ogg Opus حتى 16 ميغابايت" };
  if (size > MEDIA_LIMIT_BYTES.document) return { ok: false, reason: "الملف أكبر من 100 ميغابايت، وهو الحد الأقصى في واتساب" };
  if (IMAGE.has(mime) && size <= MEDIA_LIMIT_BYTES.image) return { ok: true, type: "image" };
  if (VIDEO.has(mime) && size <= MEDIA_LIMIT_BYTES.video) return { ok: true, type: "video" };
  if (AUDIO.has(mime) && size <= MEDIA_LIMIT_BYTES.audio) return { ok: true, type: "audio" };
  return { ok: true, type: "document" };
}

export const MAX_CAPTION = 1024;

export function canCaption(type: OutMediaType) {
  return type !== "audio" && type !== "voice" && type !== "sticker";
}

// Check the file, not just the MIME type provided by a browser. For Opus the
// first Ogg packet is OpusHead, with the channel count immediately after version.
export async function specialMediaError(file: Blob, type: SpecialMedia): Promise<string | null> {
  const bytes = new Uint8Array(await file.slice(0, 320).arrayBuffer());
  const at = (offset: number, text: string) => [...text].every((s, i) => bytes[offset + i] === s.charCodeAt(0));
  if (type === "voice") {
    const p = 27 + bytes[26];
    return at(0, "OggS") && at(p, "OpusHead") && bytes[p + 9] === 1 ? null : "يلزم تسجيل صوتي أحادي القناة بصيغة Ogg Opus";
  }
  if (!(at(0, "RIFF") && at(8, "WEBP") && at(12, "VP8"))) return "ملف الملصق ليس بصيغة WebP";
  const animated = at(12, "VP8X") && !!(bytes[20] & 2);
  return !animated && file.size > 100 * 1024 ? "الحد الأقصى للملصق الثابت 100 كيلوبايت" : null;
}

/** The message we POST for a stored file, by public link. Audio takes no caption. */
export function buildMediaSendPayload(
  to: string,
  m: { type: OutMediaType; link: string; caption?: string; filename?: string },
  replyTo?: string,
): Record<string, unknown> {
  const body: Record<string, unknown> = { link: m.link };
  if (m.caption && canCaption(m.type)) body.caption = m.caption;
  if (m.type === "voice") body.voice = true;
  const type = m.type === "voice" ? "audio" : m.type;
  if (m.type === "document" && m.filename) body.filename = m.filename;
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    ...(replyTo ? { context: { message_id: replyTo } } : {}),
    type,
    [type]: body,
  };
}
