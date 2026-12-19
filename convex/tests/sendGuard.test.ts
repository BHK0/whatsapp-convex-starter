import { describe, expect, it } from "vitest";
import { checkRecipient, GUARD_REASONS, isTestModeOn } from "../lib/sendGuard";

const TEST = "966500000042";

describe("checkRecipient (send lock guard)", () => {
  it("allows the exact test recipient while test mode is on", () => {
    expect(checkRecipient({ testMode: true, recipient: TEST, testRecipient: TEST })).toEqual({ allowed: true });
  });

  it("refuses any other number while test mode is on", () => {
    const r = checkRecipient({ testMode: true, recipient: "966500000043", testRecipient: TEST });
    expect(r).toEqual({ allowed: false, reason: GUARD_REASONS.testModeOnly });
  });

  it("accepts a formatted test number but requires canonical routing keys", () => {
    expect(checkRecipient({ testMode: true, recipient: "+966 50-000 0042", testRecipient: " 966500000042 " }).allowed).toBe(false);
    expect(checkRecipient({ testMode: true, recipient: TEST, testRecipient: "+966 500 000 042" }).allowed).toBe(true);
  });

  it("refuses everything when the test recipient is missing or empty, even with test mode off", () => {
    for (const testRecipient of [undefined, null, "", "   ", "+", "abc"]) {
      expect(checkRecipient({ testMode: true, recipient: TEST, testRecipient }).allowed).toBe(false);
      expect(checkRecipient({ testMode: false, recipient: TEST, testRecipient })).toEqual({
        allowed: false,
        reason: GUARD_REASONS.noTestRecipient,
      });
    }
  });

  it("refuses malformed recipients", () => {
    for (const recipient of [undefined, null, "", "abc", "12345", "1".repeat(16)]) {
      expect(checkRecipient({ testMode: false, recipient, testRecipient: TEST })).toEqual({
        allowed: false,
        reason: GUARD_REASONS.badRecipient,
      });
    }
  });

  it("treats a missing setting or anything but the literal false as test mode ON", () => {
    for (const testMode of [undefined, null, true, "false", 0, "", {}, "off"]) {
      expect(isTestModeOn(testMode)).toBe(true);
      expect(checkRecipient({ testMode, recipient: "966500000043", testRecipient: TEST }).allowed).toBe(false);
    }
  });

  it("allows other numbers only when test mode is exactly false", () => {
    expect(isTestModeOn(false)).toBe(false);
    expect(checkRecipient({ testMode: false, recipient: "966500000043", testRecipient: TEST })).toEqual({ allowed: true });
  });

  it("does not match on a prefix or suffix of the test number", () => {
    expect(checkRecipient({ testMode: true, recipient: TEST + "1", testRecipient: TEST }).allowed).toBe(false);
    expect(checkRecipient({ testMode: true, recipient: TEST.slice(1), testRecipient: TEST }).allowed).toBe(false);
  });
});

describe("normalizeTestRecipient", () => {
  it("accepts an international number and refuses local or malformed input", async () => {
    const { normalizeTestRecipient } = await import("../lib/sendGuard");
    expect(normalizeTestRecipient("+966 50 000 0042")).toBe("966500000042");
    for (const bad of ["0500000042", "abcd500000042", "+1 +2025550148", "000000000000", "", undefined, "9".repeat(16)]) {
      expect(normalizeTestRecipient(bad)).toBeNull();
    }
  });
});
