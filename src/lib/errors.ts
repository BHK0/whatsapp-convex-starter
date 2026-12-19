import { ConvexError } from "convex/values";

const GENERIC = "تعذّر إتمام العملية. حاول مرة أخرى.";

/** Arabic message for any thrown value; ConvexError messages are shown as they are. */
export function errorText(e: unknown): string {
  if (e instanceof ConvexError) {
    const d = e.data as unknown;
    if (typeof d === "string" && d.trim()) return d;
    if (d && typeof d === "object" && "message" in d && typeof (d as { message: unknown }).message === "string") {
      return (d as { message: string }).message;
    }
    return GENERIC;
  }
  if (isOutdatedClientError(e)) return "تم تحديث التطبيق. أعد تحميل الصفحة ثم حاول مرة أخرى.";
  if (e instanceof Error) {
    if (/network|fetch|connection/i.test(e.message)) return "انقطع الاتصال بالخادم. تحقّق من الشبكة وحاول مرة أخرى.";
    // Server errors that are not ConvexError arrive in English with a request id; keep them out of the UI.
    if (/[؀-ۿ]/.test(e.message)) return e.message;
  }
  return GENERIC;
}

/**
 * The server's "not signed in" refusal (convex/lib/access.ts). It has no code today, so it is
 * matched by its exact Arabic text; a `code` of "unauthenticated" is accepted too, for when one is added.
 */
export const SIGNED_OUT_TEXT = "يجب تسجيل الدخول أولاً";
const SIGNED_OUT_CODES = new Set(["unauthenticated", "UNAUTHENTICATED", "signedOut", "SIGNED_OUT"]);

export function isSignedOutError(e: unknown): boolean {
  if (!(e instanceof ConvexError)) return false;
  const d = e.data as unknown;
  const norm = (s: string) => s.trim().replace(/[.!؟]+$/, "");
  if (typeof d === "string") return norm(d) === SIGNED_OUT_TEXT;
  if (d && typeof d === "object") {
    const o = d as { code?: unknown; message?: unknown };
    if (typeof o.code === "string" && SIGNED_OUT_CODES.has(o.code)) return true;
    if (typeof o.message === "string" && norm(o.message) === SIGNED_OUT_TEXT) return true;
  }
  return false;
}

/**
 * This tab runs an older build than the server: it called a function that is gone, or with
 * arguments the server no longer accepts. Only a reload helps.
 */
export function isOutdatedClientError(e: unknown): boolean {
  if (!(e instanceof Error) || e instanceof ConvexError) return false;
  return /ArgumentValidationError|Could not find public function|Object is missing the required field|Object contains extra field|Value does not match validator/i.test(
    e.message,
  );
}
