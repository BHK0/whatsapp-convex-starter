import { describe, expect, it } from "vitest";
import { nextStatus, normalizeWebhookStatus } from "../lib/status";

describe("status only moves forward", () => {
  it("moves sending/queued -> sent -> delivered -> read", () => {
    expect(nextStatus("sending", "sent")).toBe("sent");
    expect(nextStatus("queued", "delivered")).toBe("delivered");
    expect(nextStatus("sent", "delivered")).toBe("delivered");
    expect(nextStatus("delivered", "read")).toBe("read");
    expect(nextStatus("sent", "read")).toBe("read"); // delivered is skipped when read at once
  });
  it("never moves backwards", () => {
    expect(nextStatus("read", "delivered")).toBeNull();
    expect(nextStatus("read", "sent")).toBeNull();
    expect(nextStatus("delivered", "sent")).toBeNull();
    expect(nextStatus("sent", "sent")).toBeNull();
  });
  it("records failed unless already delivered or read", () => {
    expect(nextStatus("sent", "failed")).toBe("failed");
    expect(nextStatus("sending", "failed")).toBe("failed");
    expect(nextStatus("delivered", "failed")).toBeNull();
    expect(nextStatus("read", "failed")).toBeNull();
    expect(nextStatus("failed", "failed")).toBeNull();
  });
  it("a later delivered/read beats failed; a late sent does not", () => {
    expect(nextStatus("failed", "delivered")).toBe("delivered");
    expect(nextStatus("failed", "sent")).toBeNull();
  });
  it("a webhook resolves uncertain and dispatching messages", () => {
    expect(nextStatus("uncertain", "delivered")).toBe("delivered");
    expect(nextStatus("uncertain", "failed")).toBe("failed");
    expect(nextStatus("dispatching", "sent")).toBe("sent");
  });
  it("leaves blocked and received alone", () => {
    expect(nextStatus("blocked", "sent")).toBeNull();
    expect(nextStatus("received", "read")).toBeNull();
  });
  it("normalises webhook statuses", () => {
    expect(normalizeWebhookStatus("DELIVERED")).toBe("delivered");
    expect(normalizeWebhookStatus("played")).toBeNull();
    expect(normalizeWebhookStatus("deleted")).toBeNull();
  });
});
