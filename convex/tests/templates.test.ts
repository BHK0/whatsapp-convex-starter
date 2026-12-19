import { describe, expect, it } from "vitest";
import {
  buildCreatePayload,
  buildTemplateSendPayload,
  buildTextSendPayload,
  mapMetaTemplateStatus,
  renderBody,
  validateTemplate,
} from "../lib/templates";

const draft = {
  name: "order_status",
  language: "ar",
  metaCategory: "UTILITY" as const,
  bodyText: "مرحباً {{1}}، طلبك جاهز.",
  exampleName: "محمد",
  buttons: [
    { text: "عرض الطلب", action: "view_order" as const },
    { text: "طلب مساعدة", action: "support" as const },
  ],
};

describe("template validation", () => {
  it("accepts a good template", () => expect(validateTemplate(draft)).toEqual([]));
  it("rejects bad names, other variables, edge placeholders and bad buttons", () => {
    expect(validateTemplate({ ...draft, name: "Order Status" }).length).toBe(1);
    expect(validateTemplate({ ...draft, bodyText: "مرحبا {{1}} و {{2}} شكراً" }).length).toBeGreaterThan(0);
    expect(validateTemplate({ ...draft, bodyText: "{{1}} مرحبا" }).length).toBe(1);
    expect(validateTemplate({ ...draft, bodyText: "مرحبا {{1}}" }).length).toBe(1);
    expect(validateTemplate({ ...draft, buttons: [{ text: "x".repeat(26), action: "none" }] }).length).toBe(1);
    expect(
      validateTemplate({ ...draft, buttons: [...draft.buttons, ..."جدهوزحطيكل".split("").map((text) => ({ text, action: "none" as const }))] }).length,
    ).toBe(1);
    expect(validateTemplate({ ...draft, buttons: [{ text: "أ", action: "view_order" }, { text: "ب", action: "view_order" }] }).length).toBe(1);
  });
});

describe("Meta payloads", () => {
  it("preserves host actions, defaults unmapped buttons to stable positions and catches collisions", () => {
    const buttons = [{ text: "A", action: "none" }, { text: "B", action: "open:details" }];
    expect(buildTemplateSendPayload({ ...draft, buttons }, "12025550123", "Ali")).toMatchObject({
      template: { components: [
        { type: "body" },
        { parameters: [{ payload: "BUTTON_0" }] },
        { parameters: [{ payload: "open:details" }] },
      ] },
    });
    for (const action of ["BUTTON_0", "x".repeat(129)]) {
      expect(validateTemplate({ ...draft, buttons: [buttons[0], { text: "B", action }] })).toHaveLength(1);
    }
  });
  it("create payload: positional, example, quick replies", () => {
    expect(buildCreatePayload(draft)).toEqual({
      name: "order_status",
      language: "ar",
      category: "UTILITY",
      parameter_format: "positional",
      components: [
        { type: "BODY", text: draft.bodyText, example: { body_text: [["محمد"]] } },
        {
          type: "BUTTONS",
          buttons: [
            { type: "QUICK_REPLY", text: "عرض الطلب" },
            { type: "QUICK_REPLY", text: "طلب مساعدة" },
          ],
        },
      ],
    });
  });
  it("create payload without a variable has no example and no buttons component", () => {
    const p = buildCreatePayload({ ...draft, bodyText: "طلبك جاهز.", buttons: [] });
    expect(p.components).toEqual([{ type: "BODY", text: "طلبك جاهز." }]);
  });
  it("send payload carries the name and one quick_reply payload per button", () => {
    expect(buildTemplateSendPayload(draft, "12025550123", "أبو خالد")).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "12025550123",
      type: "template",
      template: {
        name: "order_status",
        language: { code: "ar" },
        components: [
          { type: "body", parameters: [{ type: "text", text: "أبو خالد" }] },
          { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "view_order" }] },
          { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "support" }] },
        ],
      },
    });
  });
  it("text payload", () => {
    expect(buildTextSendPayload("12025550123", "شكراً")).toMatchObject({ type: "text", text: { body: "شكراً" } });
  });
  it("renders the contact's name", () => {
    expect(renderBody(draft.bodyText, "سعد")).toBe("مرحباً سعد، طلبك جاهز.");
  });
});

describe("template status mapping", () => {
  it("maps known events and keeps the current status for informational or unknown ones", () => {
    expect(mapMetaTemplateStatus("APPROVED", "PENDING")).toBe("APPROVED");
    expect(mapMetaTemplateStatus("REINSTATED", "PAUSED")).toBe("APPROVED");
    expect(mapMetaTemplateStatus("IN_APPEAL", "REJECTED")).toBe("PENDING");
    expect(mapMetaTemplateStatus("rejected", "PENDING")).toBe("REJECTED");
    expect(mapMetaTemplateStatus("PAUSED", "APPROVED")).toBe("PAUSED");
    expect(mapMetaTemplateStatus("PENDING_DELETION", "APPROVED")).toBe("DISABLED");
    expect(mapMetaTemplateStatus("FLAGGED", "APPROVED")).toBe("APPROVED");
    expect(mapMetaTemplateStatus("SOMETHING_NEW", "APPROVED")).toBe("APPROVED");
  });
});
