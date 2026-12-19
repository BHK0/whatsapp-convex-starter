import { describe, expect, it } from "vitest";
import { computeSignature, timingSafeEqual, verifySignature } from "../lib/signature";

const SECRET = "made-up-test-secret-not-real";
const body = new TextEncoder().encode(JSON.stringify({ object: "whatsapp_business_account", entry: [] }));

describe("Meta webhook signature", () => {
  it("matches a known HMAC-SHA256 vector", async () => {
    // RFC 4231 test case 2: key "Jefe", data "what do ya want for nothing?"
    const sig = await computeSignature(new TextEncoder().encode("what do ya want for nothing?"), "Jefe");
    expect(sig).toBe("sha256=5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  });

  it("accepts a correct signature (any hex case)", async () => {
    const sig = await computeSignature(body, SECRET);
    expect(await verifySignature(body, sig, SECRET)).toBe(true);
    expect(await verifySignature(body.buffer, "sha256=" + sig.slice(7).toUpperCase(), SECRET)).toBe(true);
  });

  it("rejects a tampered body, a wrong secret, and missing/malformed headers", async () => {
    const sig = await computeSignature(body, SECRET);
    const tampered = new TextEncoder().encode(JSON.stringify({ object: "whatsapp_business_account", entry: [1] }));
    expect(await verifySignature(tampered, sig, SECRET)).toBe(false);
    expect(await verifySignature(body, sig, "another-made-up-secret")).toBe(false);
    expect(await verifySignature(body, null, SECRET)).toBe(false);
    expect(await verifySignature(body, "", SECRET)).toBe(false);
    expect(await verifySignature(body, sig.slice(7), SECRET)).toBe(false); // no "sha256=" prefix
    expect(await verifySignature(body, "sha1=" + sig.slice(7), SECRET)).toBe(false);
    expect(await verifySignature(body, sig, undefined)).toBe(false);
    expect(await verifySignature(body, sig, "")).toBe(false);
  });

  it("compares strings without early exit", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
  });
});
