// What WhatsApp lets you do with one message: hold it (or hover it) for the emoji bar and the menu,
// swipe it to answer, see what a reply quotes, and see who reacted.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type TouchEvent } from "react";
import { createPortal } from "react-dom";
import { Camera, FileText, Headphones, MapPin, Mic, Plus, Sticker, User, Video, X, type LucideIcon } from "lucide-react";
import { cx } from "../lib/format";
import type { Message, QuotedMessage } from "../lib/types";

/** The six WhatsApp offers first. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

export const EMOJI_GROUPS: { label: string; emoji: string[] }[] = [
  {
    label: "وجوه",
    emoji: ["😀", "😃", "😄", "😁", "😆", "😅", "😂", "🤣", "😊", "😇", "🙂", "😉", "😍", "🥰", "😘", "😋", "😎", "🤩", "🥳", "😌", "🤗", "🤔", "😐", "😴", "😮", "😢", "😭", "😱", "😔", "😡"],
  },
  {
    label: "إشارات",
    emoji: ["👍", "👎", "👌", "🙏", "👏", "🙌", "🤲", "💪", "🤝", "👋", "✌️", "☝️", "✋", "🤙", "🤞", "👀"],
  },
  {
    label: "قلوب وورود",
    emoji: ["❤️", "🧡", "💛", "💚", "💙", "💜", "🤍", "🖤", "💔", "💕", "💖", "💐", "🌹", "🌷", "🌸", "🌺"],
  },
  {
    label: "مناسبات",
    emoji: ["🎉", "🎊", "🎁", "🎂", "🎈", "✨", "⭐", "🌟", "🔥", "💯", "✅", "❌", "❗", "❓", "⏰", "📍", "🕌", "🌙", "☕", "🍰", "🚗", "✈️", "📞", "📷"],
  },
];

const MEDIA_ICON: Record<string, LucideIcon> = { image: Camera, video: Video, voice: Mic, audio: Headphones, document: FileText, sticker: Sticker };
const MEDIA_LABEL: Record<string, string> = { image: "صورة", video: "فيديو", voice: "رسالة صوتية", audio: "مقطع صوتي", document: "مستند", sticker: "ملصق" };
const MARK_ICON: Record<string, LucideIcon> = { ...Object.fromEntries(Object.entries(MEDIA_LABEL).map(([k, v]) => [v, MEDIA_ICON[k]])), "موقع": MapPin, "جهة اتصال": User };

/** As much of a message as a quote of it shows. */
export function quoteOf(m: Message): QuotedMessage {
  const picture = m.media && m.media.state === "done" && (m.media.type === "image" || m.media.type === "sticker") ? m.media.url : undefined;
  return {
    _id: m._id,
    direction: m.direction,
    kind: m.kind,
    body: m.media ? (m.media.caption ?? "") : m.body,
    mediaType: m.media?.type,
    filename: m.media?.filename,
    thumbUrl: picture,
  };
}

/** The one line a quote shows: a small icon for a file, place or contact, then its words (or what it is). */
function quoteLine(q: QuotedMessage): { Icon?: LucideIcon; text: string } {
  if (q.mediaType) return { Icon: MEDIA_ICON[q.mediaType], text: q.body || (q.mediaType === "document" && q.filename) || MEDIA_LABEL[q.mediaType] };
  const m = /^\[([^\]]+)\]\s*(.*)$/.exec(q.body);
  if (m && MARK_ICON[m[1]]) return { Icon: MARK_ICON[m[1]], text: m[2] || m[1] };
  return { text: q.body };
}

/**
 * A quoted message, as WhatsApp draws it at the top of a reply (and above the reply box): a coloured
 * bar, who wrote it, its first lines, and a small copy of a quoted picture.
 */
export function Quote({
  q,
  name,
  onClick,
  className,
  tone = "bubble",
}: {
  q: QuotedMessage;
  /** the contact's name, for a message they wrote; ours say "أنت" */
  name: string;
  onClick?: () => void;
  className?: string;
  tone?: "bubble" | "bar";
}) {
  const own = q.direction === "out";
  const { Icon, text } = quoteLine(q);
  const inner = (
    <>
      <span className={cx("w-1 shrink-0", own ? "bg-wa-quote-own" : "bg-wa-quote-in")} aria-hidden />
      <span className="min-w-0 flex-1 px-2.5 py-1.5">
        <span className={cx("block truncate text-[12.5px] leading-[18px] font-medium", own ? "text-wa-quote-own-ink" : "text-wa-quote-in-ink")}>{own ? "أنت" : name}</span>
        <span className="flex items-start gap-1 text-[13.5px] leading-[19px] text-wa-2">
          {Icon && <Icon className="mt-[2.5px] size-3.5 shrink-0" aria-hidden />}
          <span dir="auto" className={cx("min-w-0 [overflow-wrap:anywhere]", tone === "bar" ? "line-clamp-1" : "line-clamp-2")}>
            {text || " "}
          </span>
        </span>
      </span>
      {q.thumbUrl && <img src={q.thumbUrl} alt="" className={cx("shrink-0 object-cover", tone === "bar" ? "size-[50px]" : "size-[56px]")} />}
    </>
  );
  const box = cx("flex w-full items-stretch overflow-hidden text-start", tone === "bar" ? "rounded-[14px] bg-wa-field" : "rounded-md bg-wa-tint", className);
  return onClick ? (
    <button type="button" onClick={onClick} className={box} title="الانتقال إلى الرسالة">
      {inner}
    </button>
  ) : (
    <span className={box}>{inner}</span>
  );
}

/** Above the reply box while answering one message; the cross drops the quote. */
export function ReplyBar({ q, name, onCancel }: { q: QuotedMessage; name: string; onCancel: () => void }) {
  return (
    <div className="anim-pop flex items-center gap-0.5 ps-1.5 pt-1.5">
      <Quote q={q} name={name} tone="bar" className="min-w-0 flex-1" />
      <button type="button" onClick={onCancel} className="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-wa-icon hover:text-wa-ink" aria-label="إلغاء الرد">
        <X className="size-5" />
      </button>
    </div>
  );
}

/** The emoji on a message: a small white pill hanging from the bubble's lower edge. */
export function ReactionPill({
  reactions,
  side,
  onClick,
}: {
  reactions: { theirs?: string; ours?: string };
  side: "in" | "out";
  onClick: () => void;
}) {
  const all = [reactions.theirs, reactions.ours].filter((e): e is string => !!e);
  if (all.length === 0) return null;
  const distinct = [...new Set(all)];
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cx(
        "anim-pop absolute -bottom-[20px] z-[1] flex h-[26px] items-center gap-0.5 rounded-full border border-wa-line bg-wa-menu px-[7px] text-[15px] leading-none shadow-[0_1px_1px_rgba(11,20,26,0.1)]",
        side === "in" ? "right-2" : "left-2",
      )}
      aria-label={`التفاعلات: ${all.join(" ")}`}
    >
      {distinct.map((e) => (
        <span key={e}>{e}</span>
      ))}
      {all.length > distinct.length && <span className="ps-0.5 text-[12px] text-wa-2 tabular-nums">{all.length}</span>}
    </button>
  );
}

export function EmojiGrid({ onPick, current }: { onPick: (emoji: string) => void; current?: string }) {
  return (
    <div className="space-y-3">
      {EMOJI_GROUPS.map((g) => (
        <section key={g.label}>
          <p className="mb-1 text-[12.5px] font-medium text-wa-2">{g.label}</p>
          <div className="grid grid-cols-8 gap-0.5">
            {g.emoji.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => onPick(e)}
                aria-pressed={current === e}
                className={cx("flex aspect-square items-center justify-center rounded-lg text-[26px] leading-none hover:bg-wa-field", current === e && "bg-wa-chip")}
              >
                {e}
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export type ActionItem = {
  key: string;
  icon: ReactNode;
  label: string;
  onClick: () => void;
  tone?: "ok" | "no";
  disabled?: boolean;
  /** a hairline above this item */
  divider?: boolean;
};

/**
 * The emoji bar above a held message and the menu under it, placed around the bubble and kept on
 * screen. The chat behind stays as it is; the held message is tinted by its own row.
 */
export function MessageActions({
  rect,
  side,
  reactions,
  items,
  onClose,
}: {
  /** where the bubble is on screen */
  rect: DOMRect;
  side: "in" | "out";
  /** absent when this message cannot be reacted to */
  reactions?: { current?: string; onPick: (emoji: string) => void; onMore: () => void };
  items: ActionItem[];
  onClose: () => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ bar?: { top: number; left: number }; menu?: { top: number; left: number } } | null>(null);
  const openedAt = useRef(Date.now());

  useLayoutEffect(() => {
    const vw = window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const gap = 8;
    const pad = 8;
    const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
    const b = bar.current;
    const m = menu.current;
    const bh = b?.offsetHeight ?? 0;
    const mh = m?.offsetHeight ?? 0;
    const leftFor = (w: number) => clamp(side === "in" ? rect.right - w : rect.left, pad, vw - pad - w);
    const next: NonNullable<typeof pos> = {};
    let barBottom = pad - gap;
    if (b) {
      const top = clamp(rect.top - bh - gap, pad, vh - pad - bh - (m ? mh + gap : 0));
      next.bar = { top, left: leftFor(b.offsetWidth) };
      barBottom = top + bh;
    }
    if (m) {
      // under the bubble when there is room, else above it; never over the emoji bar
      const below = rect.bottom + gap;
      const above = rect.top - gap - mh;
      const top = !b && below + mh > vh - pad && above >= pad ? above : clamp(below, barBottom + gap, vh - pad - mh);
      next.menu = { top, left: leftFor(m.offsetWidth) };
    }
    setPos(next);
  }, [rect, side, items.length, !!reactions]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const shadow = "shadow-[0_2px_5px_rgba(11,20,26,0.26),0_2px_10px_rgba(11,20,26,0.16)]";
  const place = (p?: { top: number; left: number }) => (p ? { top: p.top, left: p.left } : { top: 0, left: 0, visibility: "hidden" as const });

  return createPortal(
    <div className="wa fixed inset-0 z-[60]" dir="rtl">
      <div
        className="absolute inset-0"
        onClick={() => {
          // the finger that opened this is still coming up: its tap is not a request to close
          if (Date.now() - openedAt.current > 300) onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
        aria-hidden
      />
      {reactions && (
        <div ref={bar} role="toolbar" aria-label="تفاعل برمز" className={cx("fixed flex items-center gap-0.5 rounded-full bg-wa-menu p-1.5", shadow, pos && "anim-pop")} style={place(pos?.bar)}>
          {QUICK_REACTIONS.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => reactions.onPick(e)}
              aria-pressed={reactions.current === e}
              className={cx(
                "flex size-10 items-center justify-center rounded-full text-[26px] leading-none transition-transform hover:scale-125 active:scale-110",
                reactions.current === e && "bg-wa-field",
              )}
            >
              {e}
            </button>
          ))}
          <button
            type="button"
            onClick={reactions.onMore}
            className="ms-0.5 flex size-9 items-center justify-center rounded-full bg-wa-field text-wa-icon hover:bg-wa-field-hover"
            aria-label="رموز أخرى"
          >
            <Plus className="size-5" />
          </button>
        </div>
      )}
      {items.length > 0 && (
        <div ref={menu} role="menu" className={cx("fixed min-w-[212px] rounded-2xl bg-wa-menu py-1.5", shadow, pos && "anim-pop")} style={place(pos?.menu)}>
          {items.map((it) => (
            <button
              key={it.key}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              onClick={it.onClick}
              className={cx(
                "flex min-h-11 w-full items-center justify-between gap-6 px-4 text-start text-[15.5px] hover:bg-wa-hover disabled:opacity-45",
                it.divider && "mt-1.5 border-t border-wa-line pt-0.5",
                it.tone === "ok" ? "text-wa-ok" : it.tone === "no" ? "text-wa-danger" : "text-wa-ink",
              )}
            >
              <span>{it.label}</span>
              <span className={it.tone ? "" : "text-wa-icon"}>{it.icon}</span>
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body,
  );
}

/**
 * Touch gestures on one message, as in WhatsApp: hold it for the emoji bar and menu, drag it
 * sideways to answer it. `dx` is how far the bubble has been dragged.
 */
export function useMessageGestures({ onHold, onSwipe }: { onHold?: () => void; onSwipe?: () => void }) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const s = useRef<{ x: number; y: number; axis: "x" | "y" | null; timer: number | null; held: boolean; armed: boolean } | null>(null);
  const stopTimer = () => {
    if (s.current?.timer != null) {
      window.clearTimeout(s.current.timer);
      s.current.timer = null;
    }
  };
  useEffect(() => stopTimer, []);
  const end = (e: TouchEvent, cancelled: boolean) => {
    const st = s.current;
    stopTimer();
    s.current = null;
    // lifting the finger after a hold is not a tap on whatever is under it
    if (st?.held && e.cancelable) e.preventDefault();
    if (!cancelled && st?.axis === "x" && st.armed) onSwipe?.();
    setDx(0);
    setDragging(false);
  };
  const handlers = {
    onTouchStart: (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      // a voice note's seek bar and a video's controls keep their own drags
      if ((e.target as HTMLElement).closest("input, video, audio")) return;
      const t = e.touches[0];
      const st = { x: t.clientX, y: t.clientY, axis: null as "x" | "y" | null, timer: null as number | null, held: false, armed: false };
      if (onHold) {
        st.timer = window.setTimeout(() => {
          st.timer = null;
          st.held = true;
          navigator.vibrate?.(12);
          onHold();
        }, 430);
      }
      s.current = st;
    },
    onTouchMove: (e: TouchEvent) => {
      const st = s.current;
      if (!st || st.held) return;
      const t = e.touches[0];
      const mx = t.clientX - st.x;
      const my = t.clientY - st.y;
      if (!st.axis) {
        if (Math.abs(mx) < 10 && Math.abs(my) < 10) return;
        st.axis = Math.abs(mx) > Math.abs(my) * 1.2 ? "x" : "y";
        stopTimer();
      }
      if (st.axis !== "x" || !onSwipe) return;
      const d = Math.sign(mx) * Math.min(Math.abs(mx) * 0.7, 78);
      const armed = Math.abs(d) >= 50;
      if (armed && !st.armed) navigator.vibrate?.(8);
      st.armed = armed;
      setDragging(true);
      setDx(d);
    },
    onTouchEnd: (e: TouchEvent) => end(e, false),
    onTouchCancel: (e: TouchEvent) => end(e, true),
  };
  return { dx, dragging, handlers };
}

/** One to three emoji and nothing else: WhatsApp shows such a message large. */
export function isEmojiOnly(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 40 || /[\p{L}\p{N}]/u.test(t.replace(/[\u{1F1E6}-\u{1F1FF}]|️|⃣/gu, ""))) return false;
  if (!/\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]/u.test(t)) return false;
  if (typeof Intl === "undefined" || !("Segmenter" in Intl)) return false;
  const parts = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(t)].map((p) => p.segment).filter((p) => p.trim());
  return parts.length >= 1 && parts.length <= 3 && parts.every((p) => /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]/u.test(p));
}
