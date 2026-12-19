import { describe, expect, it } from "vitest";
import { metaTime, parseWebhook, scopeCheck } from "../lib/webhookParse";

// Made-up ids and numbers only.
const OURS = { phoneNumberId: "100000000000001", wabaId: "200000000000002", displayPhoneNumber: "15550000000" };
const NOW = 1_800_000_000_000;

function messagesChange(value: Record<string, unknown>, phoneNumberId = OURS.phoneNumberId) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: OURS.wabaId,
        changes: [
          {
            field: "messages",
            value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550000000", phone_number_id: phoneNumberId }, ...value },
          },
        ],
      },
    ],
  };
}

function accountChange(field: string, value: Record<string, unknown>, wabaId = OURS.wabaId) {
  return { object: "whatsapp_business_account", entry: [{ id: wabaId, time: 1_750_000_000, changes: [{ field, value }] }] };
}

describe("parseWebhook: messages", () => {
  it("parses text, button and interactive replies", () => {
    const p = parseWebhook(
      messagesChange({
        contacts: [{ profile: { name: "ضيف" }, wa_id: "966500000011", user_id: "SA.1" }],
        messages: [
          { from: "966500000011", id: "wamid.T1", timestamp: "1750000000", type: "text", text: { body: "السلام عليكم" } },
          {
            from: "966500000011",
            id: "wamid.B1",
            timestamp: "1750000001",
            type: "button",
            context: { from: "15550000000", id: "wamid.OUT1" },
            button: { payload: "details", text: "عرض التفاصيل" },
          },
          {
            from: "966500000011",
            id: "wamid.I1",
            timestamp: "1750000002",
            type: "interactive",
            interactive: { type: "button_reply", button_reply: { id: "x1", title: "نعم" } },
          },
          { from: "966500000011", id: "wamid.M1", timestamp: "1750000003", type: "image", image: { caption: "الموقع" } },
          { from: "966500000011", id: "wamid.U1", timestamp: "1750000004", type: "unsupported" },
        ],
      }),
      OURS,
      NOW,
    );
    expect(p.ignored).toBe(0);
    expect(p.messages).toHaveLength(5);
    expect(p.messages[0]).toMatchObject({ waMessageId: "wamid.T1", phone: "966500000011", profileName: "ضيف", kind: "text", body: "السلام عليكم", at: 1_750_000_000_000 });
    expect(p.messages[1]).toMatchObject({ kind: "button", body: "عرض التفاصيل", buttonPayload: "details", contextWaMessageId: "wamid.OUT1" });
    expect(p.messages[2]).toMatchObject({ kind: "interactive", body: "نعم", buttonPayload: "x1" });
    expect(p.messages[3]).toMatchObject({ kind: "media", body: "[صورة] الموقع" });
    expect(p.messages[4]).toMatchObject({ kind: "other" });
  });

  it("falls back to the BSUID when Meta hides the phone number", () => {
    const p = parseWebhook(
      messagesChange({
        contacts: [{ profile: { name: "x" }, user_id: "SA.999" }],
        messages: [{ from_user_id: "SA.999", id: "wamid.X", timestamp: "1750000000", type: "text", text: { body: "hi" } }],
      }),
      OURS,
      NOW,
    );
    expect(p.messages[0].phone).toBe("bsuid:SA.999");
  });

  it("parses statuses with errors, pricing and conversation", () => {
    const p = parseWebhook(
      messagesChange({
        statuses: [
          {
            id: "wamid.OUT1",
            status: "failed",
            timestamp: "1750000100",
            recipient_id: "966500000011",
            errors: [{ code: 131049, title: "not delivered", message: "not delivered", error_data: { details: "healthy ecosystem" } }],
          },
          {
            id: "wamid.OUT2",
            status: "sent",
            timestamp: "1750000200",
            recipient_id: "966500000012",
            pricing: { billable: true, pricing_model: "PMP", type: "regular", category: "utility" },
            conversation: { id: "c1", origin: { type: "utility" } },
          },
        ],
      }),
      OURS,
      NOW,
    );
    expect(p.statuses[0]).toMatchObject({ waMessageId: "wamid.OUT1", status: "failed", errorCode: "131049", errorDetails: "healthy ecosystem", at: 1_750_000_100_000 });
    expect(p.statuses[1]).toMatchObject({ status: "sent", pricingCategory: "utility", billable: true, pricingModel: "PMP", conversationOriginType: "utility" });
  });

  it("ignores changes for another phone number on the shared app", () => {
    const p = parseWebhook(
      messagesChange({ messages: [{ from: "966500000011", id: "wamid.T", type: "text", text: { body: "x" } }] }, "999999999999999"),
      OURS,
      NOW,
    );
    expect(p.messages).toHaveLength(0);
    expect(p.ignored).toBe(1);
  });

  it("ignores everything when our ids are not configured", () => {
    const p = parseWebhook(messagesChange({ messages: [{ from: "966500000011", id: "w", type: "text" }] }), { phoneNumberId: undefined, wabaId: undefined }, NOW);
    expect(p.ignored).toBe(1);
  });

  it("drops messages whose entry.id is another WABA even when the phone id matches", () => {
    const body = messagesChange({ messages: [{ from: "966500000011", id: "wamid.T", type: "text", text: { body: "x" } }] });
    (body.entry[0] as { id: string }).id = "999";
    const p = parseWebhook(body, OURS, NOW);
    expect(p.messages).toHaveLength(0);
    expect(p.ignored).toBe(1);
  });
});

describe("scopeCheck", () => {
  it("phone-scoped fields must name our display number; unknown number => dropped", () => {
    expect(scopeCheck(OURS.wabaId, "phone_number_name_update", { display_phone_number: "+1 555-000-0000" }, OURS)).toBeNull();
    expect(scopeCheck(OURS.wabaId, "phone_number_name_update", { display_phone_number: "15559999999" }, OURS)).toBe("otherPhone");
    expect(scopeCheck(OURS.wabaId, "phone_number_quality_update", { display_phone_number: "15550000000" }, { ...OURS, displayPhoneNumber: undefined })).toBe("otherPhone");
  });
  it("account-wide fields match on the WABA id only", () => {
    expect(scopeCheck(OURS.wabaId, "account_alerts", {}, OURS)).toBeNull();
    expect(scopeCheck("other", "account_alerts", {}, OURS)).toBe("otherWaba");
    expect(scopeCheck(OURS.wabaId, "account_update", { metadata: { phone_number_id: "x" } }, OURS)).toBe("otherPhone");
  });
  it("event keys are stable for repeats", () => {
    const a = parseWebhook(accountChange("account_alerts", { alert_info: { alert_severity: "WARNING" } }), OURS, NOW);
    const b = parseWebhook(accountChange("account_alerts", { alert_info: { alert_severity: "WARNING" } }), OURS, NOW + 5);
    expect(a.accountEvents[0].eventKey).toBe(b.accountEvents[0].eventKey);
    const s1 = parseWebhook(messagesChange({ statuses: [{ id: "w1", status: "read", timestamp: "1750000000" }] }), OURS, NOW);
    expect(s1.statuses[0].eventKey).toBe("w1|read|1750000000");
  });
});

describe("parseWebhook: template and account fields", () => {
  it("template status update", () => {
    const p = parseWebhook(
      accountChange("message_template_status_update", {
        event: "REJECTED",
        message_template_id: 123,
        message_template_name: "demo_tpl",
        message_template_language: "ar",
        reason: "INVALID_FORMAT",
        rejection_info: { reason: "bad", recommendation: "fix" },
      }),
      OURS,
      NOW,
    );
    expect(p.templateEvents[0]).toMatchObject({ type: "status", templateId: "123", name: "demo_tpl", event: "REJECTED", reason: "INVALID_FORMAT", detail: "bad — fix", at: 1_750_000_000_000 });
  });

  it("template quality, components and category updates", () => {
    const q = parseWebhook(accountChange("message_template_quality_update", { previous_quality_score: "GREEN", new_quality_score: "YELLOW", message_template_id: 5, message_template_name: "n", message_template_language: "ar" }), OURS, NOW);
    expect(q.templateEvents[0]).toMatchObject({ type: "quality", previous: "GREEN", next: "YELLOW" });
    const c = parseWebhook(accountChange("message_template_components_update", { message_template_id: 5, message_template_name: "n", message_template_language: "ar", message_template_element: "نص" }), OURS, NOW);
    expect(c.templateEvents[0]).toMatchObject({ type: "components", bodyText: "نص" });
    const done = parseWebhook(accountChange("template_category_update", { message_template_id: 5, message_template_name: "n", message_template_language: "ar", previous_category: "UTILITY", new_category: "MARKETING" }), OURS, NOW);
    expect(done.templateEvents[0]).toMatchObject({ type: "category", previous: "UTILITY", next: "MARKETING" });
    const soon = parseWebhook(
      accountChange("template_category_update", { message_template_id: 5, message_template_name: "n", message_template_language: "ar", correct_category: "MARKETING", new_category: "UTILITY", category_update_timestamp: 1_760_000_000 }),
      OURS,
      NOW,
    );
    expect(soon.templateEvents[0]).toMatchObject({ type: "category", correct: "MARKETING", effectiveAt: 1_760_000_000_000 });
  });

  it("account-level fields become account events with severity", () => {
    const name = parseWebhook(accountChange("phone_number_name_update", { display_phone_number: "15550000000", decision: "REJECTED", requested_verified_name: "متجر", rejection_reason: "NAME_FORMAT_UNACCEPTABLE" }), OURS, NOW);
    expect(name.accountEvents[0]).toMatchObject({ field: "phone_number_name_update", severity: "critical", handled: true });
    expect(name.accountEvents[0].summary).toContain("رُفض");
    const alert = parseWebhook(accountChange("account_alerts", { entity_type: "WABA", entity_id: "1", alert_info: { alert_severity: "WARNING", alert_status: "ACTIVE", alert_type: "X", alert_description: "وصف" } }), OURS, NOW);
    expect(alert.accountEvents[0]).toMatchObject({ field: "account_alerts", severity: "warning" });
    const upd = parseWebhook(accountChange("account_update", { event: "ACCOUNT_RESTRICTION" }), OURS, NOW);
    expect(upd.accountEvents[0].severity).toBe("critical");
    const q = parseWebhook(accountChange("phone_number_quality_update", { display_phone_number: "15550000000", event: "THROUGHPUT_UPGRADE", max_daily_conversations_per_business: "2000" }), OURS, NOW);
    expect(q.accountEvents[0].summary).toContain("2000");
    const cap = parseWebhook(accountChange("business_capability_update", { max_daily_conversations_per_business: 10000 }), OURS, NOW);
    expect(cap.accountEvents[0].handled).toBe(true);
  });

  it("unknown fields are kept as unhandled, raw JSON included", () => {
    const p = parseWebhook(accountChange("future_unknown_field", { foo: "bar" }), OURS, NOW);
    expect(p.accountEvents[0]).toMatchObject({ field: "future_unknown_field", handled: false, raw: '{"foo":"bar"}' });
  });

  it("ignores fields without metadata when the entry is another WABA", () => {
    const p = parseWebhook(accountChange("account_update", { event: "X" }, "999"), OURS, NOW);
    expect(p.accountEvents).toHaveLength(0);
    expect(p.ignored).toBe(1);
  });

  it("survives junk", () => {
    expect(parseWebhook(null, OURS, NOW).ignored).toBe(0);
    expect(parseWebhook({ entry: "x" }, OURS, NOW).messages).toEqual([]);
    expect(metaTime("abc", 5)).toBe(5);
  });
});
