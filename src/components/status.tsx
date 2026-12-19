import { Ban, Check, CheckCheck, Clock, HelpCircle, Mail, XCircle } from "lucide-react";
import { cx } from "../lib/format";
import { STATE_LABEL, type DeliveryState } from "../lib/labels";

/**
 * The same marks as WhatsApp, used everywhere a message state is shown:
 * one grey tick = sent, two grey ticks = delivered, two blue ticks = read.
 */
export function StateIcon({ state, className }: { state: DeliveryState; className?: string }) {
  const c = cx("shrink-0", className ?? "size-4");
  switch (state) {
    case "none":
      return <Mail className={cx(c, "text-muted")} aria-hidden />;
    case "accepted":
    case "held":
    case "queued":
    case "sending":
    case "dispatching":
      return <Clock className={cx(c, "text-wa-2")} aria-hidden />;
    case "sent":
      return <Check className={cx(c, "text-wa-2")} aria-hidden />;
    case "delivered":
      return <CheckCheck className={cx(c, "text-wa-2")} aria-hidden />;
    case "read":
      return <CheckCheck className={cx(c, "text-wa-read")} aria-hidden />;
    case "failed":
      return <XCircle className={cx(c, "text-no")} aria-hidden />;
    case "blocked":
      return <Ban className={cx(c, "text-blocked-ink")} aria-hidden />;
    case "uncertain":
      return <HelpCircle className={cx(c, "text-warn")} aria-hidden />;
  }
}

/** Tint per state: grey for sent, pale blue for delivered, stronger blue for read. */
export const STATE_PILL: Record<DeliveryState, string> = {
  none: "bg-sunk text-muted",
  queued: "bg-wait-soft text-wait",
  sending: "bg-wait-soft text-wait",
  dispatching: "bg-wait-soft text-wait",
  accepted: "bg-wait-soft text-wait",
  held: "bg-warn-soft text-warn",
  sent: "bg-wait-soft text-ink-2",
  delivered: "bg-info-soft text-info",
  read: "bg-read-soft text-read-ink font-semibold",
  failed: "bg-no-soft text-no",
  blocked: "bg-blocked-soft text-blocked-ink",
  uncertain: "bg-warn-soft text-warn",
};

export function StatePill({ state, label, className }: { state: DeliveryState; label?: string; className?: string }) {
  return (
    <span
      className={cx(
        "inline-flex max-w-full shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[13px] leading-6 font-medium whitespace-nowrap",
        STATE_PILL[state],
        className,
      )}
    >
      <StateIcon state={state} className="size-4" />
      {label ?? STATE_LABEL[state]}
    </span>
  );
}
