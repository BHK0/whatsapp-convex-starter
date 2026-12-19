// The pure recipient guard used by the send lock (convex/whatsapp/send.ts).
// Fail closed: anything unexpected means "refuse".
import { normalizePhone, isBusinessId } from "./phone";

export type GuardInput = {
  /** The raw value read from the settings row. Only the literal `false` means test mode is off. */
  testMode: unknown;
  recipient: string | null | undefined;
  /** WHATSAPP_TEST_RECIPIENT from the environment. */
  testRecipient: string | null | undefined;
  /** settings.extraTestRecipients: numbers an admin added in the app. Anything malformed is ignored. */
  extraTestRecipients?: unknown;
};

export type GuardResult = { allowed: true } | { allowed: false; reason: string };

export const GUARD_REASONS = {
  noTestRecipient: "رقم التجربة غير مضبوط في الخادم؛ تم إيقاف كل الإرسال",
  badRecipient: "رقم المستلم غير صالح",
  testModeOnly: "وضع التجربة مفعّل: الإرسال مسموح إلى أرقام التجربة فقط",
  settingsError: "تعذّرت قراءة إعداد وضع التجربة؛ تم إيقاف الإرسال",
} as const;

export const normalizeTestRecipient = normalizePhone;

/** The permanent test number plus the ones an admin adds: never more than this many in total. */
export const MAX_TEST_RECIPIENTS = 5;

/**
 * Every number that may receive messages while test mode is on: the permanent one from the
 * environment first, then at most MAX_TEST_RECIPIENTS - 1 valid, distinct added numbers.
 * No valid permanent number => [] => every send is refused.
 */
export function testRecipientSet(primaryRaw: string | null | undefined, extras: unknown): string[] {
  const primary = normalizeTestRecipient(primaryRaw);
  if (!primary) return [];
  const out = [primary];
  if (Array.isArray(extras)) {
    for (const raw of extras) {
      if (out.length >= MAX_TEST_RECIPIENTS) break;
      if (typeof raw !== "string" || normalizePhone(raw) !== raw) continue; // stored form only, no normalising
      if (!out.includes(raw)) out.push(raw);
    }
  }
  return out;
}

/** Test mode is ON unless the stored value is exactly the boolean `false`. */
export function isTestModeOn(testMode: unknown): boolean {
  return testMode !== false;
}

export function checkRecipient(input: GuardInput): GuardResult {
  try {
    const test = normalizeTestRecipient(input.testRecipient);
    // A missing or malformed test recipient refuses everything, even with test mode off.
    if (!test) return { allowed: false, reason: GUARD_REASONS.noTestRecipient };
    if (input.recipient?.startsWith("bsuid:")) {
      if (!isBusinessId(input.recipient)) return { allowed: false, reason: GUARD_REASONS.badRecipient };
      return isTestModeOn(input.testMode) ? { allowed: false, reason: GUARD_REASONS.testModeOnly } : { allowed: true };
    }
    const to = normalizePhone(input.recipient);
    if (!to || to !== input.recipient) return { allowed: false, reason: GUARD_REASONS.badRecipient };
    if (isTestModeOn(input.testMode)) {
      if (!testRecipientSet(input.testRecipient, input.extraTestRecipients).includes(to)) return { allowed: false, reason: GUARD_REASONS.testModeOnly };
    }
    return { allowed: true };
  } catch {
    return { allowed: false, reason: GUARD_REASONS.settingsError };
  }
}
