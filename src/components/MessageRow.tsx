import { useRef, type ReactNode } from "react";
import { Ban, ChevronDown, CircleAlert, CircleHelp, Clock, ExternalLink, Forward, List, Reply, Smile } from "lucide-react";
import { cx, formatTime } from "../lib/format";
import { arabicError } from "../lib/metaErrors";
import { STATE_LABEL } from "../lib/labels";
import type { Message, QuotedMessage } from "../lib/types";
import { ErrorNote } from "./ui";
import { BubbleButtons, BubbleTail, MessageText } from "./WaBubble";
import { isEmojiOnly, Quote, ReactionPill, useMessageGestures } from "./MessageActions";
import { isVisual, MessageMedia } from "./MessageMedia";

/* ---------------- Ticks ---------------- */

type OutState = "queued" | "dispatching" | "accepted" | "held" | "sent" | "delivered" | "read" | "failed" | "blocked" | "uncertain";
export const isOutState = (s: Message["status"] | undefined): s is OutState => !!s && s !== "received";

/** WhatsApp's marks: one grey tick sent, two grey delivered, two blue read; a clock while waiting. */
export function Ticks({ state, className, onDark }: { state: OutState; className?: string; onDark?: boolean }) {
  const grey = onDark ? "text-white" : "text-wa-ink-2";
  if (state === "held" || state === "accepted" || state === "queued" || state === "dispatching") return <Clock className={cx("size-[13px] shrink-0", grey, className)} aria-label={STATE_LABEL[state]} />;
  if (state === "failed") return <CircleAlert className={cx("size-[14px] shrink-0 text-wa-danger", className)} aria-label={STATE_LABEL.failed} />;
  if (state === "blocked") return <Ban className={cx("size-[13px] shrink-0 text-wa-3", className)} aria-label={STATE_LABEL.blocked} />;
  if (state === "uncertain") return <CircleHelp className={cx("size-[14px] shrink-0 text-warn", className)} aria-label={STATE_LABEL.uncertain} />;
  return (
    <svg
      viewBox="0 0 16 11"
      width="16"
      height="11"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={STATE_LABEL[state]}
      className={cx("shrink-0", state === "read" ? "text-wa-tick" : grey, className)}
    >
      {state === "sent" ? (
        <path d="M3.4 5.6 6.8 9.3 13 1.7" />
      ) : (
        <>
          <path d="M0.9 5.6 4.3 9.3 10.5 1.7" />
          <path d="M7.6 8.2 8.7 9.3 14.9 1.7" />
        </>
      )}
    </svg>
  );
}

/** Display name of the sender in the shared inbox. */
export function senderName(m: Message): string | undefined {
  return m.sentByName;
}
/** Each sender keeps one colour, as names do in a WhatsApp group. */
const NAME_COLOURS = [0, 1, 2, 3, 4, 5].map((i) => `var(--color-wa-name-${i})`);
function nameColour(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return NAME_COLOURS[h % NAME_COLOURS.length];
}

function Bubble({
  m,
  first,
  quoted,
  contactName,
  onQuote,
  onRetryMedia,
  tools,
  pill,
}: {
  m: Message;
  /** first of a run from the same sender: it carries the tail (and the sender's name) */
  first: boolean;
  /** the message this one answers: a quoted reply, or the template a pressed button belongs to */
  quoted?: QuotedMessage;
  /** who the contact's own quoted messages are from */
  contactName: string;
  /** go to the quoted message */
  onQuote?: () => void;
  onRetryMedia?: () => void;
  /** the controls shown on hover, and the emoji on this message: both sit against the bubble */
  tools?: ReactNode;
  pill?: ReactNode;
}) {
  const out = m.direction === "out";
  const media = m.media;
  // a file, place or contact card has its own controls
  const rich = !!(media || m.location || m.contacts?.length);
  const visual = isVisual(media);
  const sticker = media?.type === "sticker" && media.state === "done" && !!media.url;
  const blocked = m.status === "blocked";
  const bad = out && (m.status === "failed" || blocked || m.status === "uncertain");
  const name = out && first ? senderName(m) : undefined;
  // one to three emoji alone are shown large, as WhatsApp does
  const big = !rich && m.kind === "text" && isEmojiOnly(m.body);

  const meta = (where: "float" | "row" | "overlay") => (
    <span
      dir="rtl"
      className={cx(
        "inline-flex h-4 items-center gap-1 text-xs leading-4 font-medium whitespace-nowrap tabular-nums select-none",
        where === "float" && "float-left mt-[7px] mr-3 -mb-[3px]",
        where === "overlay" ? "absolute bottom-1 left-1.5 text-white" : "text-wa-ink-2",
      )}
    >
      <span>{formatTime(m.createdAt)}</span>
      {out && isOutState(m.status) && (
        <>
          <Ticks state={m.status} onDark={where === "overlay"} />
          {m.status === "held" && <span>{STATE_LABEL.held}</span>}
          {/* a state WhatsApp has no tick for is also said in words */}
          {bad && (
            <span className={cx("font-semibold", m.status === "failed" ? "text-wa-danger" : m.status === "uncertain" ? "text-warn" : "text-ink-2")}>
              {STATE_LABEL[m.status]}
            </span>
          )}
        </>
      )}
    </span>
  );

  const width = "max-w-[82%] lg:max-w-[65%]";
  const textSize = "text-[16px] leading-[22px] lg:text-[15px] lg:leading-[21px]";
  const mutedButtons = m.status === "failed" || blocked;

  if (sticker) {
    return (
      <div className={cx("flex flex-col", out ? "items-end" : "items-start")}>
        <div data-bubble className="relative">
          <img src={media!.url} alt="ملصق" loading="lazy" className="size-36 object-contain" />
          {tools}
          {pill}
        </div>
        <span className="mt-0.5 rounded-full bg-wa-pill/90 px-2 py-0.5 shadow-sm">{meta("row")}</span>
      </div>
    );
  }

  return (
    <div className={cx("flex flex-col", out ? "items-end" : "items-start")}>
      <div
        data-bubble
        className={cx(
          "relative flow-root rounded-lg text-start",
          // On the green bubble, nested controls (including media and quotes)
          // need stronger contrast than links on the neutral chat background.
          out && !blocked && "[--color-wa-link:#005f85] [--color-wa-2:#375746] [--color-wa-tick:#00678a] dark:[--color-wa-link:#a6e7ff] dark:[--color-wa-2:#cfebe4] dark:[--color-wa-tick:#94e5ff]",
          width,
          !out
            ? "bg-bubble-in shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]"
            : blocked
              ? "border border-dashed border-wa-held-line bg-wa-held"
              : "bg-bubble-out shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]",
          first && !blocked && (out ? "rounded-tl-none" : "rounded-tr-none"),
          visual ? "w-[330px] p-[3px]" : rich ? "p-1.5" : "px-[9px] pt-1.5 pb-2",
          m.status === "failed" && "ring-1 ring-wa-danger/45",
          m.status === "uncertain" && "ring-1 ring-st-uncertain/70",
        )}
      >
        {first && !blocked && <BubbleTail side={out ? "out" : "in"} />}
        {name && (
          <span
            className={cx("block break-all text-[13.5px] leading-5 font-semibold", rich && "px-1.5 pb-0.5")}
            style={{ color: `color-mix(in srgb, ${nameColour(name)} 45%, var(--color-wa-ink))` }}
          >
            {name}
          </span>
        )}
        {m.forwarded && (
          <span className={cx("mb-0.5 flex items-center gap-1 text-[12.5px] leading-[18px] text-wa-2 italic", rich && "px-1.5")}>
            <Forward className="size-3.5 -scale-x-100" aria-hidden />
            محوّلة
          </span>
        )}
        {quoted && <Quote q={quoted} name={contactName} onClick={onQuote}
          className={cx("[--color-wa-2:var(--color-wa-ink-2)] [&_.text-wa-2]:text-sm", rich ? "mb-1.5" : "mb-1")} />}
        {rich ? (
          <MessageMedia m={m} onRetry={onRetryMedia} meta={meta} />
        ) : m.kind === "media" ? (
          <span className={cx("block text-wa-2 italic", textSize)}>
            {m.body || "مرفق (صورة أو ملف)"}
            {meta("float")}
          </span>
        ) : big ? (
          <>
            <span dir="auto" className="block text-[40px] leading-[50px]">
              {m.body.trim()}
            </span>
            <span className="flex justify-end">{meta("row")}</span>
          </>
        ) : m.body ? (
          <>
            {m.headerText && (
              <span dir="auto" className={cx("mb-1 block font-bold [overflow-wrap:anywhere]", textSize, blocked && "text-ink-2")}>
                {m.headerText}
              </span>
            )}
            <span dir="auto" className={cx("block [overflow-wrap:anywhere]", textSize, blocked && "text-ink-2")}>
              <MessageText body={m.body} after={m.footer ? undefined : meta("float")} />
            </span>
            {m.footer && (
              <span dir="auto" className="mt-1 block text-sm leading-5 text-wa-ink-2 [overflow-wrap:anywhere]">
                {m.footer}
                {meta("float")}
              </span>
            )}
          </>
        ) : (
          <span className={cx("block text-wa-2", textSize)}>
            رسالة غير مدعومة
            {meta("float")}
          </span>
        )}
        {m.listLabel && m.buttons ? (
          <details className={cx("group/choices clear-both -mb-1 min-w-[195px] pt-2", mutedButtons && "opacity-50 grayscale")}>
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 border-t border-wa-rule-strong px-2 text-[15px] font-semibold text-wa-link [&::-webkit-details-marker]:hidden">
              <List className="size-[18px] shrink-0" />
              <span className="flex-1 group-open/choices:hidden">{m.listLabel}</span>
              <span className="hidden flex-1 group-open/choices:block">إخفاء الخيارات</span>
              <ChevronDown className="size-[18px] shrink-0 group-open/choices:rotate-180" />
            </summary>
            <ol className="divide-y divide-wa-rule border-t border-wa-rule text-[15px]">
              {m.buttons.map((choice, i) => (
                <li key={choice} className="flex min-h-11 items-center gap-3 px-2 py-2 [overflow-wrap:anywhere]">
                  <span className="text-[13px] font-medium text-wa-ink-2 tabular-nums">{i + 1}</span>{choice}
                </li>
              ))}
            </ol>
          </details>
        ) : m.linkUrl && m.buttons ? (
          <div className="clear-both -mb-1 pt-2">
            <a href={m.linkUrl} target="_blank" rel="noreferrer" className="flex min-h-11 items-center justify-center gap-2 border-t border-wa-rule px-2 text-[15px] font-medium text-wa-link">
              <ExternalLink className="size-4 shrink-0" /> {m.buttons[0]}
            </a>
          </div>
        ) : m.buttons && m.buttons.length > 0 && (
          // a record of the buttons the contact saw (WhatsApp shows them the same way to the sender)
          <BubbleButtons buttons={m.buttons} types={m.buttonTypes} muted={mutedButtons} />
        )}
        {tools}
        {pill}
      </div>
      {bad && (
        <ErrorNote
          className={cx("mt-1 w-full", width)}
          tone={m.status === "failed" ? "no" : m.status === "uncertain" ? "warn" : "wait"}
          arabic={m.errorArabic ?? arabicError(m.errorCode, m.errorMessage, blocked ? "blocked" : m.status === "uncertain" ? "uncertain" : "failed")}
          code={m.errorCode}
          raw={m.errorMessage}
        />
      )}
    </div>
  );
}

/**
 * One message in the chat with everything WhatsApp lets you do to it: hold it (or right-click, or the
 * arrow that shows on hover) for the emoji bar and the menu, drag it sideways or double-click to answer.
 */
export function MessageRow({
  it,
  contactName,
  flash,
  selected,
  canReply,
  canReact,
  ours,
  onReply,
  onActions,
  onPill,
  onQuote,
  onRetryMedia,
}: {
  it: Extract<Row, { kind: "msg" }>;
  contactName: string;
  /** just jumped to from a quote: it lights up for a moment */
  flash: boolean;
  /** its emoji bar and menu are open: the row is tinted, as a selected message is in WhatsApp */
  selected: boolean;
  canReply: boolean;
  canReact: boolean;
  /** our emoji on it, counting one still on its way */
  ours?: string;
  onReply: () => void;
  onActions: (rect: DOMRect, mode: "all" | "react") => void;
  onPill: () => void;
  onQuote?: () => void;
  onRetryMedia: () => void;
}) {
  const m = it.m;
  const out = m.direction === "out";
  const live = !it.leaving;
  const row = useRef<HTMLDivElement>(null);
  const open = (mode: "all" | "react") => {
    const el = row.current?.querySelector("[data-bubble]");
    if (el) onActions(el.getBoundingClientRect(), mode);
  };
  const { dx, dragging, handlers } = useMessageGestures({ onHold: live ? () => open("all") : undefined, onSwipe: canReply ? onReply : undefined });
  const theirs = m.reactions?.theirs;
  const marked = !!(theirs || ours);
  const visual = isVisual(m.media);
  const hover = "hidden lg:flex lg:opacity-0 lg:group-hover/msg:opacity-100 lg:focus-visible:opacity-100";
  return (
    <div
      ref={row}
      data-mid={m._id}
      className={cx(
        "group/msg wa-msg relative -mx-[18px] px-[18px] lg:-mx-[6.82%] lg:px-[6.82%]",
        it.first ? "pt-3" : it.m.kind === "template" ? "pt-2" : "pt-1",
        marked && "pb-[22px]",
        flash && "wa-flash",
        selected && "bg-wa-deep/14",
      )}
      style={{ touchAction: "pan-y" }}
      {...handlers}
      onContextMenu={(e) => {
        if (!live) return;
        e.preventDefault();
        open("all");
      }}
      onDoubleClick={() => {
        if (!canReply || !window.matchMedia("(pointer: fine)").matches) return;
        window.getSelection()?.removeAllRanges();
        onReply();
      }}
    >
      {canReply && dx !== 0 && (
        <span
          className={cx(
            "pointer-events-none absolute top-1/2 flex size-8 items-center justify-center rounded-full bg-wa-pill/90 text-wa-icon shadow-sm",
            dx > 0 ? "left-3" : "right-3",
          )}
          style={{ opacity: Math.min(1, Math.abs(dx) / 50), transform: `translateY(-50%) scale(${0.6 + Math.min(0.4, Math.abs(dx) / 125)})` }}
          aria-hidden
        >
          <Reply className="size-[18px]" />
        </span>
      )}
      <div className={cx(!dragging && "transition-transform duration-200")} style={dx ? { transform: `translateX(${dx}px)` } : undefined}>
        <Bubble
          m={m}
          first={it.first}
          quoted={it.quoted}
          contactName={contactName}
          onQuote={onQuote}
          onRetryMedia={onRetryMedia}
          tools={
            live && (
              <>
                <button
                  type="button"
                  onClick={() => open("all")}
                  aria-label="خيارات الرسالة"
                  title="خيارات الرسالة"
                  className={cx(
                    "absolute top-[3px] left-[3px] z-[2] size-[26px] items-center justify-center rounded-full",
                    hover,
                    visual
                      ? "bg-black/35 text-white"
                      : out
                        ? "bg-bubble-out text-wa-3 shadow-[0_0_5px_5px_var(--color-bubble-out)]"
                        : "bg-bubble-in text-wa-3 shadow-[0_0_5px_5px_var(--color-bubble-in)]",
                  )}
                >
                  <ChevronDown className="size-5" />
                </button>
                {canReact && (
                  <button
                    type="button"
                    onClick={() => open("react")}
                    aria-label="تفاعل برمز"
                    title="تفاعل"
                    className={cx(
                      "absolute top-1/2 z-[2] size-7 -translate-y-1/2 items-center justify-center rounded-full bg-[#0b141a]/20 text-white hover:bg-[#0b141a]/35",
                      hover,
                      out ? "-right-9" : "-left-9",
                    )}
                  >
                    <Smile className="size-[18px]" />
                  </button>
                )}
              </>
            )
          }
          pill={marked && <ReactionPill reactions={{ theirs, ours }} side={out ? "out" : "in"} onClick={onPill} />}
        />
      </div>
    </div>
  );
}

export type Row = { kind: "unread"; key: string; count: number } | { kind: "msg"; key: string; m: Message; first: boolean; quoted?: QuotedMessage; leaving?: boolean };
