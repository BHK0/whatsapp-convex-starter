import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  ArrowRight,
  Ban,
  CheckCheck,
  ChevronDown,
  Copy,
  FileText,
  FlaskConical,
  Info,
  Lock,
  Mic,
  MoreVertical,
  Paperclip,
  Reply,
  SendHorizontal,
  Smile,
  Trash2,
  X,
} from "lucide-react";
import { ConfirmSheet, Sheet, Spinner, Switch } from "../components/ui";
import { ChatAttachments } from "../components/ChatAttachments";
import { useVoiceRecorder } from "../components/VoiceRecorder";
import { SendTemplateSheet } from "./InboxTemplate";
import { sendProblem, useRun, useToast } from "../components/toast";
import { MessageRow, senderName, type Row } from "../components/MessageRow";
import { MessageTimeline } from "../components/MessageTimeline";
import { AudioPlayer, sizeText, WaAvatar } from "../components/MessageMedia";
import {
  EmojiGrid,
  MessageActions,
  quoteOf,
  ReplyBar,
  type ActionItem,
} from "../components/MessageActions";
import { canCaption, classifyUpload, MAX_CAPTION, specialMediaError, type OutMediaType, type SpecialMedia } from "../../convex/lib/media";
import { cx, toLocalPhone, windowHoursLeft, windowOpen } from "../lib/format";
import { hoursText } from "../lib/arabic";
import { ConvexError } from "convex/values";
import { arabicError } from "../lib/metaErrors";
import type { Conversation, Message, QuotedMessage } from "../lib/types";

/** Provide these from a host app to customize actions on messages and contact details. */
export interface ChatExtensions {
  messageActions?: (message: Message, conversation: Conversation) => ActionItem[];
  renderContactDetails?: (conversation: Conversation) => ReactNode;
  allowTemplates?: boolean;
}

export const titleOf = (c: Conversation) => c.contactName ?? c.profileName ?? toLocalPhone(c.phone);
const messageId = (id: string) => id as Id<"messages">;


const weekdayFmt = new Intl.DateTimeFormat("ar-SA-u-nu-latn-ca-gregory", { weekday: "long" });
const fullDateFmt = new Intl.DateTimeFormat("ar-SA-u-nu-latn-ca-gregory", { day: "numeric", month: "long", year: "numeric" });
const startOfDay = (ts: number) => {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
/** The day chip, as WhatsApp words it: today, yesterday, the weekday for the past week, then the date. */
function dayLabel(ts: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / 86_400_000);
  if (days <= 0) return "اليوم";
  if (days === 1) return "أمس";
  if (days < 7) return weekdayFmt.format(ts);
  return fullDateFmt.format(ts);
}

/** A message the user has just sent, shown at once (with a clock) while it travels to the server. */
type Outgoing = {
  key: string;
  body: string;
  file?: { name: string; size: number; type: OutMediaType; url: string };
  at: number;
  /** the message it answers, shown quoted at once */
  quoted?: QuotedMessage;
  /** the server's messages that were already there, so its copy of this one can be told apart */
  known: Set<string>;
};
const sameOutgoing = (m: Message, o: Outgoing) =>
  m.direction === "out" && !o.known.has(m._id) && (o.file ? !!m.media : m.kind === "text" && m.body === o.body);
/** Which outgoing messages the server has not shown yet; each server message answers for one of them at most. */
function stillLeaving(list: Message[], outgoing: Outgoing[]): Outgoing[] {
  const taken = new Set<string>();
  return outgoing.filter((o) => {
    const hit = list.find((m) => !taken.has(m._id) && sameOutgoing(m, o));
    if (hit) taken.add(hit._id);
    return !hit;
  });
}
type Day = { key: string; label: string; rows: Row[] };

export interface ChatViewProps extends ChatExtensions {
  c: Conversation;
  viewer: { email: string; isAdmin: boolean; testMode: boolean };
  onClose: () => void;
  onDelete?: () => void;
}

/** Render a thread without the inbox list. Pass api.inbox.conversation and api.inbox.overview
 * results as c and viewer. A change of account or chat always drops pending local UI state. */
export function ChatView(props: ChatViewProps) {
  return <Thread key={props.viewer.email + "/" + props.c._id} {...props} />;
}

function Thread({ c, viewer, allowTemplates = true, onClose, onDelete, messageActions, renderContactDetails }: ChatViewProps) {
  const { isAdmin, email } = viewer;
  const conversationId = c._id as Id<"conversations">;
  const messages: Message[] | undefined = useQuery(api.inbox.messages, { conversationId, limit: 200 });
  const markRead = useMutation(api.inbox.markRead);
  const sendText = useAction(api.inbox.sendText);
  const sendMedia = useAction(api.inbox.sendMedia);
  const generateUploadUrl = useMutation(api.inbox.generateUploadUrl);
  const sendChat = useAction(api.inbox.sendChat);
  const shareActivity = useAction(api.whatsapp.send.shareActivity);
  const setBlocked = useAction(api.whatsapp.send.setBlocked);
  const retryMedia = useMutation(api.inbox.retryMedia);
  const react = useAction(api.inbox.react);
  const { run } = useRun();
  const toast = useToast();
  const [text, setText] = useState("");
  const [attachment, setAttachment] = useState<{ file: File; as?: SpecialMedia } | null>(null);
  const file = attachment?.file;
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [blockConfirm, setBlockConfirm] = useState<boolean | null>(null);
  const [previewUrl, setPreviewUrl] = useState(true);
  const picker = useRef<HTMLInputElement>(null);
  const stickerPicker = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileKind = file ? classifyUpload(file.type, file.size, attachment?.as) : null;
  const noCaption = !!fileKind?.ok && !canCaption(fileKind.type);
  const needsPreview = !!fileKind?.ok && (fileKind.type === "image" || !!attachment?.as);
  const thumb = useMemo(() => (file && needsPreview ? URL.createObjectURL(file) : null), [file, needsPreview]);
  useEffect(
    () => () => {
      if (thumb) URL.revokeObjectURL(thumb);
    },
    [thumb],
  );
  const pickFile = async (f: File | undefined, as?: SpecialMedia) => {
    if (!f) return;
    const k = classifyUpload(f.type, f.size, as);
    if (!k.ok) return toast.error(new Error(k.reason));
    if (as) {
      const issue = await specialMediaError(f, as);
      if (issue) return toast.error(new Error(issue));
    }
    setAttachment({ file: f, as });
  };
  const [tplOpen, setTplOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [inspect, setInspect] = useState<Message | null>(null);
  // the message being answered, the one whose emoji bar and menu are open, and the ones behind the two sheets
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [acting, setActing] = useState<{ m: Message; rect: DOMRect; mode: "all" | "react" } | null>(null);
  const [emojiFor, setEmojiFor] = useState<Message | null>(null);
  const [reactionsOf, setReactionsOf] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [emojiBox, setEmojiBox] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const blocked = !!c.blockedAt;
  const open = !blocked && windowOpen(c.lastInboundAt, now);
  const canTemplate = allowTemplates && !blocked;
  // Display the server's allowlist decision, even if a contact still carries an old test flag.
  const testBlocked = viewer.testMode && !c.isTestNumber;
  const canSend = open && !testBlocked;
  const voice = useVoiceRecorder((f) => void pickFile(f, "voice"), canSend);
  const empty = !text.trim() && !file;
  const activityKey = "whatsapp.activity." + email;
  const [activity, setActivity] = useState(() => {
    try { return localStorage.getItem(activityKey) ?? "off"; } catch { return "off"; }
  });
  const chooseActivity = (mode: "off" | "read" | "typing") => {
    setActivity(mode);
    try { localStorage.setItem(activityKey, mode); } catch { /* Applies to this view only. */ }
  };
  const inbound = messages?.findLast((m) => m.direction === "in" && m.onWhatsApp);
  const lastShared = useRef<string | null>(null);
  const lastTyping = useRef(0);
  const showTyping = () => {
    if (activity !== "typing" || !inbound || !canSend || Date.now() - lastTyping.current < 22_000) return;
    lastTyping.current = Date.now();
    void shareActivity({ messageId: messageId(inbound._id), typing: true }).catch(() => {});
  };

  // how many were unread when the chat was opened: WhatsApp marks where they start
  const unreadAtOpen = useRef(c.unreadCount);
  const unreadFrom = useRef<string | null | undefined>(undefined);
  const [unreadShown, setUnreadShown] = useState(true);
  if (messages && unreadFrom.current === undefined) {
    const ins = messages.filter((m) => m.direction === "in");
    unreadFrom.current = unreadAtOpen.current > 0 ? (ins[Math.max(0, ins.length - unreadAtOpen.current)]?._id ?? null) : null;
  }

  useEffect(() => {
    if (!messages) return;
    const read = () => {
      if (document.visibilityState !== "visible") return;
      if (c.unreadCount > 0) void markRead({ conversationId }).catch(() => {});
      if (!blocked && !testBlocked && (activity === "read" || activity === "typing") && inbound &&
        lastShared.current !== inbound._id && Date.now() - inbound.createdAt < 30 * 86400_000) {
        lastShared.current = inbound._id;
        void shareActivity({ messageId: messageId(inbound._id), typing: false }).catch(() => {});
      }
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [conversationId, c.unreadCount, markRead, messages, inbound, blocked, testBlocked, shareActivity, activity]);

  /*
   * Sending, the WhatsApp way: the box clears and the bubble is there at once with a clock; the ticks
   * follow as the server reports them. Sends go out one after the other, in the order they were typed.
   */
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const latest = useRef<Message[]>([]);
  latest.current = messages ?? [];
  const line = useRef<Promise<void>>(Promise.resolve());
  const seq = useRef(0);
  const urls = useRef(new Set<string>());
  useEffect(() => {
    const all = urls.current;
    return () => all.forEach((u) => URL.revokeObjectURL(u));
  }, []);
  const leaving = useMemo(() => stillLeaving(messages ?? [], outgoing), [messages, outgoing]);
  const shown = useMemo<Message[]>(
    () => [
      ...(messages ?? []),
      ...leaving.map(
        (o): Message => ({
          _id: o.key,
          direction: "out",
          kind: o.file ? "media" : "text",
          body: o.body,
          media: o.file ? { type: o.file.type, state: "done", url: o.file.url, filename: o.file.name, size: o.file.size, caption: o.body || undefined } : undefined,
          status: "queued",
          sentByName: email,
          quoted: o.quoted,
          createdAt: o.at,
        }),
      ),
    ],
    [messages, leaving, email],
  );
  const leavingKeys = useMemo(() => new Set(leaving.map((o) => o.key)), [leaving]);

  const today = startOfDay(now);
  const days = useMemo(() => {
    const out: Day[] = [];
    const list = shown;
    let prev: Message | undefined;
    list.forEach((m, i) => {
      const day = startOfDay(m.createdAt);
      const newDay = !prev || startOfDay(prev.createdAt) !== day;
      if (newDay) out.push({ key: `d${day}`, label: dayLabel(m.createdAt, today), rows: [] });
      const rows = out[out.length - 1].rows;
      const unreadHere = unreadShown && unreadFrom.current === m._id;
      if (unreadHere) rows.push({ kind: "unread", key: "unread", count: unreadAtOpen.current });
      const first = newDay || unreadHere || !prev || prev.direction !== m.direction || (m.direction === "out" && senderName(prev) !== senderName(m));
      let quoted = m.quoted;
      if (!quoted && m.direction === "in" && m.kind === "button") {
        // an older button press, stored before the app kept what each message answers
        for (let j = i - 1; j >= 0 && !quoted; j--) if (list[j].direction === "out" && list[j].buttons?.includes(m.body)) quoted = quoteOf(list[j]);
      }
      rows.push({ kind: "msg", key: m._id, m, first, quoted, leaving: leavingKeys.has(m._id) });
      prev = m;
    });
    return out;
  }, [shown, leavingKeys, unreadShown, today]);

  /* Scrolling: open at the unread mark (or the end), then stay at the end while new content arrives unless the reader has scrolled up. */
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const unreadMark = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const placed = useRef(false);
  const [away, setAway] = useState(false);
  const toEnd = (smooth?: boolean) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };
  const loaded = messages !== undefined;
  const lastId = shown[shown.length - 1]?._id;
  const lastOut = shown[shown.length - 1]?.direction === "out";
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !loaded) return;
    if (!placed.current) {
      placed.current = true;
      const mark = unreadMark.current;
      if (mark && mark.offsetTop - 72 < el.scrollHeight - el.clientHeight) {
        el.scrollTop = Math.max(0, mark.offsetTop - 72);
        stick.current = false;
        setAway(true);
      } else toEnd();
      return;
    }
    if (stick.current || lastOut) toEnd();
  }, [lastId, lastOut, loaded]);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    // pictures that finish loading, or the keyboard opening, must not push the latest message out of view
    const ro = new ResizeObserver(() => {
      if (stick.current) toEnd();
    });
    if (content.current) ro.observe(content.current);
    if (scroller.current) ro.observe(scroller.current);
    return () => ro.disconnect();
  }, [loaded]);

  // the reply box grows with its text
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
    el.style.overflowY = el.scrollHeight > 132 ? "auto" : "hidden";
  }, [text, open]);

  const sendFile = async (file: File, caption: string, replyTo?: Id<"messages">) => {
    const url = await generateUploadUrl({});
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
    if (!res.ok) throw new Error("تعذّر رفع الملف، تحقق من الاتصال وحاول مرة أخرى");
    const { storageId } = (await res.json()) as { storageId: Id<"_storage"> };
    return sendMedia({
      conversationId, storageId, replyTo, as: attachment?.as, caption: caption || undefined, filename: file.name || undefined,
    });
  };

  const send = () => {
    const t = noCaption ? "" : text.trim();
    const f = file;
    const kind = fileKind;
    if (!canSend || (f ? !kind?.ok : !t)) return;
    if (f && t.length > MAX_CAPTION) return toast.error(new Error(`الوصف أطول من ${MAX_CAPTION} حرفًا`));
    const rt = replyTo;
    const o: Outgoing = {
      key: `leaving-${++seq.current}`,
      body: t,
      at: Date.now(),
      quoted: rt ? quoteOf(rt) : undefined,
      known: new Set(latest.current.map((m) => m._id)),
    };
    if (f && kind?.ok) {
      const url = URL.createObjectURL(f);
      urls.current.add(url);
      o.file = { name: f.name, size: f.size, type: kind.type, url };
    }
    const drop = () => {
      if (o.file && urls.current.delete(o.file.url)) URL.revokeObjectURL(o.file.url);
      setOutgoing((xs) => xs.filter((x) => x.key !== o.key));
    };
    setOutgoing((xs) => [...xs, o]);
    if (!noCaption) setText("");
    setAttachment(null);
    setPreviewUrl(true);
    setReplyTo(null);
    setEmojiBox(false);
    setUnreadShown(false);
    stick.current = true;
    line.current = line.current.then(async () => {
      try {
        const replyTo = rt ? messageId(rt._id) : undefined;
        const r = await (f ? sendFile(f, t, replyTo) : sendText({ conversationId, text: t, replyTo, previewUrl }));
        // the message is stored either way: a failed or blocked one says so on its own bubble, and here
        const problem = sendProblem(r);
        if (problem) toast.error(new ConvexError(problem));
        // the server's copy normally arrives first and replaces this one; if it is slow, do not wait for ever
        if (latest.current.some((m) => m.direction === "out" && !o.known.has(m._id))) drop();
        else window.setTimeout(drop, 4000);
      } catch (e) {
        // refused before anything was stored: nothing was sent, so hand the words back to be sent again
        const stored = latest.current.some((m) => sameOutgoing(m, o));
        drop();
        toast.error(e);
        if (!stored) {
          setText((cur) => cur || t);
          if (attachment) setAttachment((cur) => cur ?? attachment);
          if (rt) setReplyTo((cur) => cur ?? rt);
        }
      }
    });
  };
  // tapping send must not close the phone keyboard: the reply box keeps the focus it had
  const typing = useRef(false);

  // free replies and reactions go out only inside the 24-hour window (and not to a real number in test mode)
  const contactName = titleOf(c);
  const preferredName = c.contactGreetingName?.trim();
  const startReply = (m: Message) => {
    setActing(null);
    setReplyTo(m);
    input.current?.focus();
  };
  const jumpTo = (id: string) => {
    const el = content.current?.querySelector(`[data-mid="${CSS.escape(id)}"]`);
    if (!el) return toast.error(new ConvexError("الرسالة الأصلية أقدم من الرسائل المعروضة هنا"));
    stick.current = false;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setFlash(id);
    window.setTimeout(() => setFlash((cur) => (cur === id ? null : cur)), 1700);
  };

  /*
   * Reactions, the WhatsApp way: the emoji is on the message at once and goes to the contact behind it;
   * the same emoji again takes it off. `mine` holds the ones the server has not confirmed yet.
   */
  const [mine, setMine] = useState<Record<string, string>>({});
  const oursOf = (m: Message) => (m._id in mine ? mine[m._id] : (m.reactions?.ours ?? ""));
  useEffect(() => {
    setMine((cur) => {
      const waiting = Object.entries(cur).filter(([id, e]) => (messages?.find((m) => m._id === id)?.reactions?.ours ?? "") !== e);
      return waiting.length === Object.keys(cur).length ? cur : Object.fromEntries(waiting);
    });
  }, [messages]);
  const reactTo = (m: Message, emoji: string) => {
    const next = oursOf(m) === emoji ? "" : emoji;
    setMine((cur) => ({ ...cur, [m._id]: next }));
    const forget = () =>
      setMine((cur) => {
        if (cur[m._id] !== next) return cur;
        const { [m._id]: _gone, ...rest } = cur;
        return rest;
      });
    react({ messageId: messageId(m._id), emoji: next })
      .then((r) => {
        if (r.status === "sent" || r.status === "accepted" || r.status === "held") return window.setTimeout(forget, 4000);
        forget();
        toast.error(new ConvexError(arabicError(r.errorCode, r.errorMessage, r.status)));
      })
      .catch((e) => {
        forget();
        toast.error(e);
      });
  };
  const canReactTo = (m: Message) => canSend && m.direction === "in" && !!m.onWhatsApp;
  const canReplyTo = (m: Message) => canSend && !!m.onWhatsApp;

  const copy = (words: string) => {
    navigator.clipboard?.writeText(words).then(
      () => toast.ok("نُسخ النص"),
      () => toast.error(new ConvexError("تعذّر النسخ")),
    );
  };
  const itemsFor = (m: Message): ActionItem[] => {
    const items: ActionItem[] = [];
    const close = () => setActing(null);
    if (canReplyTo(m)) items.push({ key: "reply", icon: <Reply className="size-5" />, label: "رد", onClick: () => startReply(m) });
    const words = m.media ? (m.media.caption ?? "") : m.location || m.contacts?.length ? "" : m.body;
    if (words)
      items.push({
        key: "copy",
        icon: <Copy className="size-5" />,
        label: "نسخ",
        onClick: () => {
          close();
          copy(words);
        },
      });
    if (m.direction === "out")
      items.push({
        key: "info",
        icon: <Info className="size-5" />,
        label: "معلومات الرسالة",
        onClick: () => {
          close();
          setInspect(m);
        },
      });
    for (const item of messageActions?.(m, c) ?? []) {
      items.push({ ...item, onClick() { close(); item.onClick(); } });
    }
    return items;
  };
  const openActions = (m: Message, rect: DOMRect, mode: "all" | "react") => {
    if (mode === "react" ? !canReactTo(m) : !canReactTo(m) && itemsFor(m).length === 0) return;
    setMenuOpen(false);
    setActing({ m, rect, mode });
  };
  const insertEmoji = (e: string) => {
    const el = input.current;
    const a = el?.selectionStart ?? text.length;
    const z = el?.selectionEnd ?? a;
    setText(text.slice(0, a) + e + text.slice(z));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(a + e.length, a + e.length);
    });
  };
  const reacted = reactionsOf ? shown.find((m) => m._id === reactionsOf) : undefined;

  // under the name, where WhatsApp says "online" or "last seen": whether a free reply is possible now
  const windowText = blocked ? "جهة الاتصال محظورة" : testBlocked
    ? "الإرسال متوقف في وضع التجربة"
    : open
      ? `تبقّى للردّ ${hoursText(windowHoursLeft(c.lastInboundAt!, now))}`
      : canTemplate
        ? "نافذة الرد مغلقة · قالب فقط"
        : "نافذة الرد مغلقة";
  const iconButton = "inline-flex size-[46px] shrink-0 items-center justify-center rounded-full text-wa-icon hover:text-wa-ink disabled:opacity-35";
  const shadow = "shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]";

  return (
    <div dir="rtl" className="wa wa-wallpaper flex h-full flex-col">
      <header className="relative z-20 flex min-h-[58px] shrink-0 items-center gap-1 border-b border-wa-line bg-wa-header ps-1 pe-1 lg:min-h-[60px] lg:ps-4">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-11 w-9 shrink-0 items-center justify-center rounded-full text-wa-ink lg:hidden"
          aria-label="العودة إلى المحادثات"
        >
          <ArrowRight className="size-6" />
        </button>
        <button type="button" onClick={() => setInfoOpen(true)} className="flex min-w-0 flex-1 items-center gap-2.5 py-1.5 text-start" title="معلومات المحادثة">
          <WaAvatar className="size-10" />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              {/* a long name wraps to a second line: the family name at its end is what tells contacts apart */}
              <span className="line-clamp-2 text-[17px] leading-6 font-semibold [overflow-wrap:anywhere]">
                {contactName}
                {preferredName && preferredName !== contactName && <span className="text-[15px] font-medium text-wa-ink-2"> ({preferredName})</span>}
              </span>
              {c.contactIsTest && <span className="shrink-0 rounded bg-brass-soft px-1.5 text-[11px] leading-[18px] text-brass-ink">تجربة</span>}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[13px] leading-5 text-wa-ink-2">
              <span className={cx("font-medium", canSend && "text-wa-chip-ink")}>{windowText}</span>
              {!c.phone.startsWith("bsuid:") && <bdi dir="ltr" className="num tabular-nums">{toLocalPhone(c.phone)}</bdi>}
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          className={iconButton}
          aria-label="خيارات المحادثة"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          <MoreVertical className="size-[22px]" />
        </button>
        {menuOpen && (
          <>
            <button type="button" className="fixed inset-0 z-30 cursor-default" aria-label="إغلاق القائمة" onClick={() => setMenuOpen(false)} />
            <div
              role="menu"
              className="anim-pop absolute end-2 top-[52px] z-40 min-w-52 origin-top-left rounded-xl bg-wa-menu py-2 shadow-[0_2px_5px_rgba(11,20,26,0.26),0_2px_10px_rgba(11,20,26,0.16)]"
            >
              <MenuItem
                icon={<Info className="size-5" />}
                onClick={() => {
                  setMenuOpen(false);
                  setInfoOpen(true);
                }}
              >
                معلومات المحادثة
              </MenuItem>
              {canTemplate && (
                <MenuItem
                  icon={<FileText className="size-5" />}
                  disabled={testBlocked}
                  onClick={() => {
                    setMenuOpen(false);
                    setTplOpen(true);
                  }}
                >
                  إرسال قالب
                </MenuItem>
              )}
              <MenuItem
                icon={<CheckCheck className="size-5" />}
                onClick={() => {
                  setMenuOpen(false);
                  setPrivacyOpen(true);
                }}
              >
                خصوصية القراءة والكتابة
              </MenuItem>
              {isAdmin && (blocked || open) && (
                <MenuItem
                  icon={<Ban className="size-5" />}
                  disabled={testBlocked}
                  danger={!blocked}
                  onClick={() => {
                    setMenuOpen(false);
                    setBlockConfirm(!blocked);
                  }}
                >
                  {blocked ? "إلغاء حظر جهة الاتصال" : "حظر جهة الاتصال"}
                </MenuItem>
              )}
              {onDelete && !blocked && (
                <MenuItem
                  icon={<Trash2 className="size-5" />}
                  danger
                  onClick={() => {
                    setMenuOpen(false);
                    onDelete();
                  }}
                >
                  حذف المحادثة
                </MenuItem>
              )}
            </div>
          </>
        )}
      </header>

      <div className="relative min-h-0 flex-1">
        <div
          ref={scroller}
          className="h-full overflow-y-auto"
          onScroll={(e) => {
            const el = e.currentTarget;
            const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
            stick.current = gap < 80;
            setAway(gap > 220);
          }}
        >
          {messages === undefined ? (
            <div className="flex h-full items-center justify-center">
              <Spinner className="size-6 text-wa-2" />
            </div>
          ) : messages.length === 0 ? (
            <p className={cx("mx-auto mt-10 w-fit rounded-lg bg-wa-pill/95 px-3 py-1.5 text-center text-[13px] text-wa-2", shadow)}>لا رسائل في هذه المحادثة بعد.</p>
          ) : (
            <div ref={content} className="px-[18px] pt-1 pb-2 lg:px-[6%]">
              {days.map((d) => (
                <section key={d.key}>
                  <p className={cx("mx-auto my-3 w-fit rounded-lg bg-wa-pill px-3 py-[5px] text-[13px] leading-[18px] font-medium text-wa-ink-2", shadow)}>
                    {d.label}
                  </p>
                  {d.rows.map((it) =>
                    it.kind === "unread" ? (
                      <div key={it.key} ref={unreadMark} className="-mx-[18px] my-3 bg-wa-pill/55 py-1.5 text-center lg:-mx-[6.82%]">
                        <span className={cx("inline-block rounded-full bg-wa-pill px-4 py-1 text-[12.5px] leading-[17px] text-wa-icon", shadow)}>{unreadText(it.count)}</span>
                      </div>
                    ) : (
                      <MessageRow
                        key={it.key}
                        it={it}
                        contactName={contactName}
                        flash={flash === it.m._id}
                        selected={acting?.m._id === it.m._id}
                        canReply={!it.leaving && canReplyTo(it.m)}
                        canReact={!it.leaving && canReactTo(it.m)}
                        ours={oursOf(it.m) || undefined}
                        onReply={() => startReply(it.m)}
                        onActions={(rect, mode) => openActions(it.m, rect, mode)}
                        onPill={() => setReactionsOf(it.m._id)}
                        onQuote={it.quoted && !it.leaving ? () => jumpTo(it.quoted!._id) : undefined}
                        onRetryMedia={() => void run("retryMedia", () => retryMedia({ messageId: messageId(it.m._id) })).catch(() => {})}
                      />
                    ),
                  )}
                </section>
              ))}
            </div>
          )}
        </div>
        {away && (
          <button
            type="button"
            onClick={() => toEnd(true)}
            className="absolute bottom-3 left-3 flex size-10 items-center justify-center rounded-full bg-wa-menu text-wa-icon shadow-[0_1px_1px_rgba(11,20,26,0.06),0_2px_5px_rgba(11,20,26,0.2)] lg:left-5"
            aria-label="الانتقال إلى آخر رسالة"
          >
            <ChevronDown className="size-6" />
          </button>
        )}
      </div>

      <div className="pb-safe relative shrink-0">
        {emojiBox && open && (
          <>
            <button type="button" className="fixed inset-0 z-30 cursor-default" aria-label="إغلاق الرموز" onClick={() => setEmojiBox(false)} />
            <div className="anim-pop absolute start-4 bottom-full z-40 mb-2 max-h-[340px] w-[372px] overflow-y-auto rounded-2xl bg-wa-menu p-3 shadow-[0_2px_5px_rgba(11,20,26,0.26),0_2px_10px_rgba(11,20,26,0.16)]">
              <EmojiGrid onPick={insertEmoji} />
            </div>
          </>
        )}
        {testBlocked && open && (
          <p role="status" className="mx-2 mb-1.5 flex items-start gap-2 rounded-xl bg-brass-soft px-3 py-2 text-[13px] leading-5 font-medium text-brass-ink shadow-sm lg:mx-4">
            <FlaskConical className="mt-0.5 size-4 shrink-0 text-brass" aria-hidden />
            وضع التجربة مفعّل: الإرسال إلى هذا الرقم متوقف.
          </p>
        )}
        {canSend && !file && /https?:\/\/\S+/i.test(text) && (
          <label className="mx-2 mb-1.5 flex w-fit items-center gap-2 rounded-xl bg-wa-composer px-3 py-2 text-[13px] text-wa-2 shadow-sm lg:mx-4">
            <input type="checkbox" className="size-4 accent-wa" checked={previewUrl} onChange={(e) => setPreviewUrl(e.target.checked)} />
            إظهار معاينة الرابط في واتساب
          </label>
        )}
        {open && file && (
          <div className={cx("mx-1.5 mb-1.5 flex items-center gap-2.5 rounded-2xl bg-wa-composer py-2 ps-2.5 pe-1 lg:mx-4", shadow)}>
            {thumb && attachment?.as === "voice" ? (
              <span className="min-w-0 flex-1">
                <AudioPlayer key={thumb} src={thumb} mime={file.type} voice label="التسجيل" />
              </span>
            ) : (
              <>
                {thumb ? (
                  <img src={thumb} alt="" className="size-11 shrink-0 rounded-lg object-contain" />
                ) : (
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-wa-field text-wa-2">
                    <FileText className="size-6" strokeWidth={1.5} aria-hidden />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span dir="auto" className="block truncate text-[14.5px] leading-5 font-medium">
                    {file.name}
                  </span>
                  <span className="block text-[12px] leading-[18px] text-wa-2">
                    {fileKind?.ok ? { image: "يُرسل صورة", video: "يُرسل فيديو", audio: "يُرسل مقطعًا صوتيًا", document: "يُرسل ملفًا", voice: "رسالة صوتية", sticker: "يُرسل ملصقًا" }[fileKind.type] : ""}
                    {" · "}
                    {sizeText(file.size)}
                  </span>
                </span>
              </>
            )}
            <button type="button" onClick={() => setAttachment(null)} className={iconButton} aria-label="إزالة الملف">
              <X className="size-5" />
            </button>
          </div>
        )}
        {blocked ? (
          <div className="flex items-center justify-center gap-3 border-t border-wa-line bg-wa-header px-4 py-3 text-sm text-wa-2">
            <Ban className="size-4" /> جهة الاتصال محظورة على واتساب
            {isAdmin && <button type="button" disabled={testBlocked} onClick={() => setBlockConfirm(false)} className="font-semibold text-wa-deep disabled:opacity-40">إلغاء الحظر</button>}
          </div>
        ) : open ? voice.bar || (
          <div className="flex items-end gap-1.5 px-1.5 pb-1.5 lg:px-4 lg:pb-3">
            <input ref={stickerPicker} type="file" className="hidden" accept="image/webp,.webp"
              onChange={(e) => {
                void pickFile(e.target.files?.[0], "sticker");
                e.target.value = "";
              }} />
            <input
              ref={picker}
              type="file"
              className="hidden"
              onChange={(e) => {
                void pickFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <div className={cx("min-w-0 flex-1 rounded-[23px] bg-wa-composer", shadow)}>
              {replyTo && <ReplyBar q={quoteOf(replyTo)} name={contactName} onCancel={() => setReplyTo(null)} />}
              <div className="flex min-h-[46px] items-end">
              <button
                type="button"
                disabled={testBlocked}
                onClick={() => setEmojiBox((v) => !v)}
                className="hidden size-[46px] shrink-0 items-center justify-center rounded-full text-wa-icon hover:text-wa-ink disabled:opacity-35 lg:inline-flex"
                aria-label="رموز تعبيرية"
                aria-expanded={emojiBox}
                title="رموز تعبيرية"
              >
                <Smile className="size-[23px]" strokeWidth={1.8} />
              </button>
              {canTemplate && (
                <button type="button" disabled={testBlocked} onClick={() => setTplOpen(true)} className={iconButton} aria-label="إرسال قالب" title="إرسال قالب">
                  <FileText className="size-[22px]" strokeWidth={1.8} />
                </button>
              )}
              <textarea
                ref={input}
                rows={1}
                disabled={testBlocked || noCaption}
                value={noCaption ? "" : text}
                onChange={(e) => {
                  setText(e.target.value);
                  if (e.target.value.trim()) showTyping();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(min-width: 1024px)").matches) {
                    e.preventDefault();
                    send();
                  }
                  if (e.key === "Escape" && (replyTo || emojiBox)) {
                    e.preventDefault();
                    setReplyTo(null);
                    setEmojiBox(false);
                  }
                }}
                placeholder={
                  testBlocked
                    ? "الرد متوقف في وضع التجربة"
                    : file
                      ? noCaption
                        ? "يُرسل بلا وصف"
                        : "أضف وصفًا (اختياري)"
                      : "اكتب رسالة"
                }
                aria-label="نص الرد"
                className={cx(
                  "min-w-0 flex-1 resize-none bg-transparent py-[11px] text-[16px] leading-6 text-wa-ink outline-none placeholder:text-wa-3 disabled:cursor-not-allowed",
                  !canTemplate && "ps-4 lg:ps-0",
                )}
              />
              <button
                type="button"
                disabled={testBlocked}
                onClick={() => setAttachmentsOpen(true)}
                className={iconButton}
                aria-label="إرفاق أو إرسال رسالة تفاعلية"
                title="إرفاق أو إرسال رسالة تفاعلية"
              >
                <Paperclip className="size-[22px]" strokeWidth={1.8} />
              </button>
              </div>
            </div>
            <button
              type="button"
              onPointerDown={() => {
                typing.current = document.activeElement === input.current;
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (empty) {
                  setEmojiBox(false);
                  return void voice.start();
                }
                send();
                if (typing.current) input.current?.focus();
              }}
              disabled={testBlocked}
              className={cx(
                "inline-flex size-[46px] shrink-0 items-center justify-center rounded-full",
                shadow,
                testBlocked ? "bg-wa-disabled text-white" : "bg-wa text-on-wa",
              )}
              aria-label={empty ? "تسجيل رسالة صوتية" : "إرسال"}
              title={empty ? "تسجيل رسالة صوتية" : "إرسال"}
            >
              {empty ? <Mic className="size-[23px]" /> : <SendHorizontal className="size-[22px] -scale-x-100 fill-current" strokeWidth={1.2} />}
            </button>
          </div>
        ) : testBlocked ? (
          // window closed AND test mode: one notice, no template offer beside a button that would not work
          <p role="status" className="mx-2 mb-2 flex items-start gap-2 rounded-xl bg-brass-soft px-3 py-2.5 text-[14px] leading-6 text-brass-ink shadow-sm lg:mx-4">
            <FlaskConical className="mt-1 size-4 shrink-0 text-brass" aria-hidden />
            <span>
              <span className="block font-medium">وضع التجربة مفعّل: الإرسال إلى هذا الرقم متوقف.</span>
              <span className="block text-[13px] leading-5">
                ونافذة الرد مغلقة، فبعد إيقاف وضع التجربة لا يُرسل إليه إلا قالب.
              </span>
            </span>
          </p>
        ) : (
          // where WhatsApp says "you can't send messages here": why, and the one thing that works
          <div className="border-t border-wa-line bg-wa-header px-4 py-3 text-center">
            <p className="mx-auto max-w-lg text-[13.5px] leading-[21px] text-wa-2">
              <Lock className="me-1 mb-0.5 inline size-3.5" aria-hidden />
              {(c.lastInboundAt
                ? "مرّ أكثر من 24 ساعة على آخر رسالة من هذا الرقم، فلا يسمح واتساب بالرد الحر."
                : "لم يكتب هذا الرقم بعد، فلا يسمح واتساب بالرد الحر.") + (canTemplate ? " يمكنك إرسال قالب معتمد." : "")}
            </p>
            {canTemplate && (
              <button
                type="button"
                onClick={() => setTplOpen(true)}
                className="mt-2.5 inline-flex min-h-10 items-center gap-2 rounded-full bg-wa px-5 text-[15px] font-medium text-on-wa hover:bg-wa/90"
              >
                <FileText className="size-[18px]" aria-hidden />
                إرسال قالب
              </button>
            )}
          </div>
        )}
      </div>

      {attachmentsOpen && canSend && (
        <ChatAttachments
          name={contactName}
          onClose={() => setAttachmentsOpen(false)}
          onFile={(sticker) => (sticker ? stickerPicker : picker).current?.click()}
          onSend={async (chat) => {
            await line.current;
            const result = await sendChat({ conversationId, chat, replyTo: replyTo ? messageId(replyTo._id) : undefined });
            const problem = sendProblem(result);
            if (problem) toast.error(new ConvexError(problem));
            setReplyTo(null);
            setUnreadShown(false);
          }}
        />
      )}
      <Sheet open={privacyOpen} title="خصوصية القراءة والكتابة" onClose={() => setPrivacyOpen(false)}>
        <div className="space-y-3">
          <p className="text-[15px] leading-6 text-ink-2">اختر ما يظهر لجهات الاتصال عند ردّك من هذا المتصفح. يسري اختيارك على جميع المحادثات.</p>
          <div className="flex min-h-14 items-center justify-between gap-3">
            <span className="text-base font-semibold">إظهار علامتَي القراءة للطرف الآخر
              <span className="mt-1 block text-sm font-medium text-ink-2">{activity !== "off" ? "مفعّل" : "متوقف"}</span>
            </span>
            <Switch label="إظهار علامتَي القراءة للطرف الآخر" checked={activity !== "off"} onChange={(v) => chooseActivity(v ? "read" : "off")} />
          </div>
          <div className="flex min-h-14 items-center justify-between gap-3 border-t border-line pt-3">
            <span><span className="block text-base font-semibold">إظهار مؤشر الكتابة عند الرد</span>
              <span className="mt-1 block text-sm font-medium leading-6 text-ink-2">{activity === "typing" ? "مفعّل" : activity === "off" ? "متوقف · يتطلب تفعيل إشعار القراءة أولًا" : "متوقف"}</span>
            </span>
            <Switch label="إظهار مؤشر الكتابة عند الرد" checked={activity === "typing"} disabled={activity === "off"} onChange={(v) => chooseActivity(v ? "typing" : "read")} />
          </div>
        </div>
      </Sheet>
      {isAdmin && blockConfirm !== null && (
        <ConfirmSheet
          open
          onClose={() => setBlockConfirm(null)}
          title={blockConfirm ? "حظر جهة الاتصال؟" : "إلغاء الحظر؟"}
          confirmLabel={blockConfirm ? "حظر" : "إلغاء الحظر"}
          danger={blockConfirm}
          text={blockConfirm ? `بعد الحظر لن تتمكّنوا من تبادل الرسائل مع ${contactName} عبر رقم واتساب هذا.` : `سيتمكّن ${contactName} من مراسلتكم على واتساب مجددًا.`}
          onConfirm={async () => {
            await run("block", () => setBlocked({ conversationId, block: blockConfirm }), blockConfirm ? "حُظرت جهة الاتصال" : "أُلغي الحظر");
            setBlockConfirm(null);
          }}
        />
      )}
      {canTemplate && !testBlocked && tplOpen && <SendTemplateSheet onClose={() => setTplOpen(false)} conversationId={conversationId} name={titleOf(c)} />}
      <ChatInfoSheet open={infoOpen} onClose={() => setInfoOpen(false)} c={c} windowText={windowText} onDelete={onDelete} details={infoOpen && renderContactDetails?.(c)} />
      <MessageTimeline open={!!inspect} messageId={inspect?._id} onClose={() => setInspect(null)} />
      {acting && (
        <MessageActions
          rect={acting.rect}
          side={acting.m.direction}
          reactions={
            canReactTo(acting.m)
              ? {
                  current: oursOf(acting.m) || undefined,
                  onPick: (e) => {
                    setActing(null);
                    reactTo(acting.m, e);
                  },
                  onMore: () => {
                    setEmojiFor(acting.m);
                    setActing(null);
                  },
                }
              : undefined
          }
          items={acting.mode === "react" ? [] : itemsFor(acting.m)}
          onClose={() => setActing(null)}
        />
      )}
      <Sheet open={!!emojiFor} onClose={() => setEmojiFor(null)} title="تفاعل برمز">
        <div className="wa">
          <EmojiGrid
            current={emojiFor ? oursOf(emojiFor) || undefined : undefined}
            onPick={(e) => {
              const m = emojiFor;
              setEmojiFor(null);
              if (m) reactTo(m, e);
            }}
          />
        </div>
      </Sheet>
      <Sheet open={!!reacted} onClose={() => setReactionsOf(null)} title="التفاعلات">
        {reacted && (
          <ul className="wa divide-y divide-wa-line">
            {reacted.reactions?.theirs && (
              <li className="flex items-center gap-3 py-2.5">
                <WaAvatar className="size-10" />
                <span className="min-w-0 flex-1 truncate text-[16px]">{contactName}</span>
                <span className="text-[26px] leading-none">{reacted.reactions.theirs}</span>
              </li>
            )}
            {oursOf(reacted) && (
              <li>
                <button
                  type="button"
                  disabled={!canReactTo(reacted)}
                  onClick={() => {
                    setReactionsOf(null);
                    reactTo(reacted, oursOf(reacted));
                  }}
                  className="flex w-full items-center gap-3 py-2.5 text-start"
                >
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-wa-chip text-[13px] font-semibold text-wa-chip-ink">أنت</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[16px]">أنت</span>
                    {canReactTo(reacted) && <span className="block text-[13px] text-wa-2">اضغط للإزالة</span>}
                  </span>
                  <span className="text-[26px] leading-none">{oursOf(reacted)}</span>
                </button>
              </li>
            )}
          </ul>
        )}
      </Sheet>
    </div>
  );
}

function unreadText(n: number): string {
  if (n === 1) return "رسالة واحدة غير مقروءة";
  if (n === 2) return "رسالتان غير مقروءتين";
  return `${n} ${n <= 10 ? "رسائل" : "رسالة"} غير مقروءة`;
}

function MenuItem({
  icon,
  children,
  onClick,
  danger,
  disabled,
}: {
  icon: ReactNode;
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "flex min-h-11 w-full items-center gap-3 px-4 text-start text-[15px] hover:bg-wa-hover disabled:opacity-40",
        danger ? "text-wa-danger" : "text-wa-ink",
      )}
    >
      <span className={danger ? "" : "text-wa-icon"}>{icon}</span>
      {children}
    </button>
  );
}

/** What WhatsApp shows when the name at the top is tapped: who this is, and what can be done with the chat. */
function ChatInfoSheet({
  open,
  onClose,
  c,
  windowText,
  onDelete,
  details,
}: {
  open: boolean;
  onClose: () => void;
  c: Conversation;
  windowText: string;
  onDelete?: () => void;
  details?: ReactNode;
}) {
  const rows: Array<[string, ReactNode]> = [["حالة الرد", windowText]];
  if (c.profileName && c.profileName !== titleOf(c)) rows.push(["الاسم في واتساب", <span dir="auto">{c.profileName}</span>]);
  return (
    <Sheet open={open} onClose={onClose} title="معلومات المحادثة">
      <div className="wa">
        <div className="flex flex-col items-center pb-4 text-center">
          <WaAvatar className="size-24" />
          <p className="mt-3 text-[21px] leading-8 font-medium [overflow-wrap:anywhere]">{titleOf(c)}</p>
          <p className="num text-[16px] leading-6 text-wa-2">{toLocalPhone(c.phone)}</p>
          {(c.contactIsTest || !c.contactId) && (
            <p className="mt-1.5 flex flex-wrap justify-center gap-1.5">
              {c.contactIsTest && <span className="rounded bg-brass-soft px-2 text-[12px] leading-6 text-brass-ink">تجربة</span>}
              {!c.contactId && <span className="rounded bg-wa-field px-2 text-[12px] leading-6 text-wa-icon">غير محفوظ</span>}
            </p>
          )}
        </div>
        {details}
        <dl className="divide-y divide-wa-line border-y border-wa-line">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-4 py-3">
              <dt className="shrink-0 text-[14px] text-wa-2">{k}</dt>
              <dd className="min-w-0 text-end text-[15px] [overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
        </dl>
        {onDelete && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onDelete();
            }}
            className="mt-2 flex min-h-12 w-full items-center gap-3 rounded-lg px-1 text-[15.5px] text-wa-danger hover:bg-wa-danger-soft"
          >
            <Trash2 className="size-5" aria-hidden />
            حذف المحادثة
          </button>
        )}
      </div>
    </Sheet>
  );
}
