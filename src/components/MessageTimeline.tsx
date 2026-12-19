import { Ban, Check, CheckCheck, Clock, Eye, HelpCircle, Send, XCircle } from "lucide-react";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { formatDateTime, cx } from "../lib/format";
import { arabicError } from "../lib/metaErrors";
import { ErrorNote, Sheet, Spinner } from "./ui";

const EVENT: Record<string, { label: string; icon: typeof Check; tone: string }> = {
  queued: { label: "في الانتظار", icon: Clock, tone: "text-wait bg-wait-soft" },
  sending: { label: "جارٍ الإرسال", icon: Clock, tone: "text-wait bg-wait-soft" },
  dispatching: { label: "جارٍ الإرسال", icon: Clock, tone: "text-wait bg-wait-soft" },
  accepted: { label: "استلمتها واتساب", icon: Send, tone: "text-info bg-info-soft" },
  held: { label: "قيد مراجعة الجودة", icon: Clock, tone: "text-warn bg-warn-soft" },
  api_accepted: { label: "استلمتها واتساب", icon: Send, tone: "text-info bg-info-soft" },
  api_error: { label: "رفضتها واتساب", icon: XCircle, tone: "text-no bg-no-soft" },
  api_uncertain: { label: "غير مؤكدة: انقطع الاتصال", icon: HelpCircle, tone: "text-warn bg-warn-soft" },
  uncertain: { label: "غير مؤكدة", icon: HelpCircle, tone: "text-warn bg-warn-soft" },
  played: { label: "شُغّلت", icon: Eye, tone: "text-info bg-info-soft" },
  sent: { label: "أُرسلت", icon: Check, tone: "text-wa-2 bg-wait-soft" },
  delivered: { label: "وصلت", icon: CheckCheck, tone: "text-wa-2 bg-info-soft" },
  read: { label: "قُرئت", icon: CheckCheck, tone: "text-wa-read bg-read-soft" },
  failed: { label: "فشلت", icon: XCircle, tone: "text-no bg-no-soft" },
  blocked: { label: "محجوبة", icon: Ban, tone: "text-ink-2 bg-sunk" },
};

const SEND_STATE: Record<string, string> = {
  held_for_quality_assessment: "أخّرتها واتساب مؤقتًا لتقييم جودة القالب قبل التسليم",
  paused: "أوقفت واتساب تسليم هذا القالب مؤقتًا",
};

/** Full status history of one outgoing message, from queue to read or failure. */
export function MessageTimeline({
  open,
  messageId,
  title,
  subtitle,
  onClose,
}: {
  open: boolean;
  messageId: string | undefined;
  title?: string;
  /** e.g. the recipient's phone, shown under the name */
  subtitle?: string;
  onClose: () => void;
}) {
  const events = useQuery(api.inbox.messageEvents, open && messageId ? { messageId: messageId as Id<"messages"> } : "skip");
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title ?? "حالة الرسالة"}
      subtitle={subtitle && <span className="tabular-nums">{subtitle}</span>}
    >
      {!messageId ? (
        <p className="py-6 text-center text-[15px] text-muted">لم تُرسل بعد، فلا يوجد سجل لها.</p>
      ) : events === undefined ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : events.length === 0 ? (
        <p className="py-6 text-center text-[15px] text-muted">لم تُرسل بعد. ما زالت في الانتظار.</p>
      ) : (
        <ol className="relative space-y-0 pb-2">
          {events.map((e, i) => {
            const meta = EVENT[e.status] ?? { label: e.status, icon: Clock, tone: "text-wait bg-wait-soft" };
            const Icon = meta.icon;
            const last = i === events.length - 1;
            return (
              <li key={i} className="relative flex gap-3 pb-5">
                {!last && <span className="absolute start-[19px] top-10 bottom-0 w-px bg-line-strong" aria-hidden />}
                <span className={cx("relative flex size-10 shrink-0 items-center justify-center rounded-full", meta.tone)}>
                  <Icon className="size-[18px]" aria-hidden />
                </span>
                <div className="min-w-0 flex-1 pt-1.5">
                  <p className="text-[15px] font-semibold">{meta.label}</p>
                  <p className="text-[13px] text-muted">{formatDateTime(e.at)}</p>
                  {e.sendState && e.sendState !== "accepted" && (
                    <p className="mt-1 text-[13px] leading-5 text-warn">{SEND_STATE[e.sendState] ?? e.sendState}</p>
                  )}
                  {(e.errorCode !== undefined || e.errorMessage || e.errorTitle || e.errorArabic) && (
                    <ErrorNote
                      className="mt-2"
                      tone={e.status === "blocked" ? "wait" : e.status === "api_uncertain" || e.status === "uncertain" ? "warn" : "no"}
                      arabic={
                        e.errorArabic ??
                        arabicError(
                          e.errorCode,
                          e.errorMessage ?? e.errorTitle,
                          e.status === "blocked" ? "blocked" : e.status === "api_uncertain" || e.status === "uncertain" ? "uncertain" : "failed",
                        )
                      }
                      code={e.errorCode}
                      raw={[e.errorTitle, e.errorMessage, e.errorDetails]
                        .filter((x, j, a): x is string => !!x && a.indexOf(x) === j)
                        .join(" — ") || undefined}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Sheet>
  );
}
