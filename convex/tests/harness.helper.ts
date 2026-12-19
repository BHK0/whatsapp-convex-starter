/// <reference types="vite/client" />
// Shared setup for behavioural tests (convex-test). The ".helper.ts" name keeps this file out of
// both the Convex deploy (multiple dots) and the vitest run (not *.test.ts).
// Everything is made up: fake ids, fake token, 9665000000NN phones. fetch is ALWAYS mocked.
import { convexTest } from "convex-test";
import { vi } from "vitest";
import schema from "../schema";

export const modules = import.meta.glob(["../**/*.ts", "../_generated/*.js", "!../**/*.*.ts", "!../node_modules/**"]);

export const TEST_NUMBER = "966500000042";
export const ADMIN = "admin@example.invalid";
export const MEMBER = "member@example.invalid";

export function setEnv(extra: Record<string, string | undefined> = {}) {
  vi.stubEnv("WHATSAPP_TEST_RECIPIENT", TEST_NUMBER);
  vi.stubEnv("WHATSAPP_MARKETING_API", "enabled");
  vi.stubEnv("WHATSAPP_ADMINS", ADMIN);
  vi.stubEnv("WHATSAPP_MEMBERS", MEMBER);
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "100000000000001");
  vi.stubEnv("WHATSAPP_BUSINESS_ACCOUNT_ID", "200000000000002");
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "fake-token-for-tests");
  for (const [k, val] of Object.entries(extra)) vi.stubEnv(k, val ?? "");
}

export type MetaReply = { status: number; json?: unknown } | "throw";

/** Replace fetch: every call is recorded and answered from `replies` (last one repeats). */
export function mockFetch(replies: MetaReply[]) {
  const calls: { url: string; body: unknown }[] = [];
  let i = 0;
  const fn = vi.fn(async (url: unknown, init?: { body?: unknown }) => {
    // a file upload's body is not JSON: it is kept as it came
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url: String(url), body });
    const r = replies[Math.min(i++, replies.length - 1)];
    if (r === "throw") throw new TypeError("network down (mock)");
    return new Response(r.json === undefined ? "not json" : JSON.stringify(r.json), { status: r.status });
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

export const ACCEPTED = (id = "wamid.MOCK1"): MetaReply => ({ status: 200, json: { messages: [{ id }] } });

export function newT() {
  const t = convexTest(schema, modules);
  return t;
}
export type T = ReturnType<typeof newT>;

export async function signIn(t: T, email: string) {
  return { as: t.withIdentity({ subject: email, email, emailVerified: true }), userId: email };
}

/** Settings row with test mode set as given (tests only; production code has one path to OFF). */
export async function settingsRow(t: T, testMode: boolean, extra: Record<string, unknown> = {}) {
  await t.run(async (ctx) => {
    const s = await ctx.db.query("settings").first();
    const row = {
      testMode,
      ...extra,
    };
    if (s) await ctx.db.replace(s._id, row);
    else await ctx.db.insert("settings", row);
  });
}

export async function approvedTemplate(t: T, name = "demo_tpl") {
  return await t.run(async (ctx) =>
    ctx.db.insert("templates", {
      name,
      language: "ar",
      metaCategory: "MARKETING",
      bodyText: "مرحبًا {{1}}، لديك رسالة جديدة.",
      exampleName: "محمد",
      buttons: [{ text: "مزيد من المعلومات", action: "details" }],
      status: "APPROVED",
      createdAt: 1,
      updatedAt: 1,
    }),
  );
}

export async function contact(t: T, n: number, extra: Record<string, unknown> = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("contacts", {
      name: `جهة اتصال ${n}`,
      phone: `9665000000${String(n).padStart(2, "0")}`,
      isTest: false,
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    } as never),
  );
}
