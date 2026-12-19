import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { timingSafeEqual, verifySignature } from "./lib/signature";

/** Meta webhook bodies are small; anything larger is refused before hashing. */
export const MAX_WEBHOOK_BYTES = 1_000_000;

const http = httpRouter();

// Meta verification handshake.
http.route({
  path: "/whatsapp/webhook",
  method: "GET",
  handler: httpAction(async (_ctx, request) => {
    const url = new URL(request.url);
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    if (mode === "subscribe" && expected && token !== null && timingSafeEqual(token, expected) && challenge) {
      return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
    }
    return new Response("Forbidden", { status: 403 });
  }),
});

// Events. The signature is checked on the raw bytes BEFORE anything is parsed or stored.
http.route({
  path: "/whatsapp/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BYTES) return new Response("Payload too large", { status: 413 });
    const raw = await request.arrayBuffer();
    if (raw.byteLength > MAX_WEBHOOK_BYTES) return new Response("Payload too large", { status: 413 });
    const ok = await verifySignature(raw, request.headers.get("x-hub-signature-256"), process.env.META_APP_SECRET);
    if (!ok) return new Response("Invalid signature", { status: 401 });
    const body = new TextDecoder().decode(raw);
    try {
      await ctx.runMutation(internal.whatsapp.webhook.ingest, { body });
    } catch (e) {
      // The ingest transaction rolled back: keep the raw body in its own transaction.
      const error = e instanceof Error ? e.message : "unknown";
      console.error("webhook ingest failed", error);
      try {
        await ctx.runMutation(internal.whatsapp.webhook.recordFailure, { error, body });
      } catch {
        // Could not even store it: let Meta retry later.
        return new Response("Temporary failure", { status: 500 });
      }
    }
    return new Response("OK", { status: 200 });
  }),
});

export default http;
