// Meta webhook signature: X-Hub-Signature-256: sha256=<hex HMAC-SHA256(raw body, app secret)>.
// Pure (Web Crypto only) so it runs in Convex and in vitest.

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function computeSignature(rawBody: Uint8Array | ArrayBuffer, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const data = rawBody instanceof Uint8Array ? rawBody : new Uint8Array(rawBody);
  const mac = await crypto.subtle.sign("HMAC", key, data as unknown as ArrayBuffer);
  return "sha256=" + toHex(mac);
}

/** Constant-time string compare (length is not secret: both are sha256= + 64 hex chars). */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifySignature(
  rawBody: Uint8Array | ArrayBuffer,
  header: string | null | undefined,
  secret: string | null | undefined,
): Promise<boolean> {
  if (!secret || !header) return false;
  const given = header.trim().toLowerCase();
  if (!/^sha256=[0-9a-f]{64}$/.test(given)) return false;
  const expected = await computeSignature(rawBody, secret);
  return timingSafeEqual(given, expected);
}
