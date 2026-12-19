import { useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  Camera, FileText, Headphones, MapPin, MessagesSquare, Mic, Search, Sticker,
  Trash2, User, Video, type LucideIcon,
} from "lucide-react";
import { Button, ConfirmSheet, EmptyState, FadeRow, Spinner } from "../components/ui";
import { useRun } from "../components/toast";
import { isOutState, Ticks } from "../components/MessageRow";
import { WaAvatar } from "../components/MessageMedia";
import { cx, formatStamp } from "../lib/format";
import type { Conversation, InboxFilter } from "../lib/types";
import { ChatView, titleOf, type ChatExtensions } from "./InboxConversation";

const chatId = (id: string) => id as Id<"conversations">;

/** A filter pill as in WhatsApp's chat list: grey, and pale green when chosen. */
function WaChip({ active, onClick, count, children }: { active: boolean; onClick: () => void; count?: number; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        "inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[14.5px] whitespace-nowrap transition-colors",
        active ? "bg-wa-chip font-medium text-wa-chip-ink" : "bg-wa-field text-wa-icon hover:bg-wa-field-hover",
      )}
    >
      {children}
      {count !== undefined && <span className="num">{count}</span>}
    </button>
  );
}

/** Controlled selection lets a host route directly to a chat. Omit both props for local selection. */
export interface InboxScreenProps extends ChatExtensions {
  conversationId?: string | null;
  onConversationChange?: (id: string | null) => void;
  /** Optional host action, e.g. a button to open a new conversation from a contact. */
  headerAction?: ReactNode;
}

export function InboxScreen({ conversationId, onConversationChange, headerAction, allowTemplates = true, messageActions, renderContactDetails }: InboxScreenProps = {}) {
  const [selected, setSelected] = useState<string | null>(null);
  const id = conversationId === undefined ? selected : conversationId;
  const select = (next: string | null) => {
    if (conversationId === undefined) setSelected(next);
    onConversationChange?.(next);
  };
  const viewer = useQuery(api.inbox.overview, {});
  const isAdmin = viewer?.isAdmin;
  const deleteConversation = useMutation(api.inbox.deleteConversation);
  const { run } = useRun();
  const [toDelete, setToDelete] = useState<Conversation | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>({ kind: "all" });
  const { results, status, loadMore } = usePaginatedQuery(api.inbox.conversations, {}, { initialNumItems: 100 });
  const unread = useQuery(api.inbox.unread, {});
  const conversations = useMemo(() => {
    if (status === "LoadingFirstPage") return undefined;
    const query = search.trim().toLowerCase();
    const digits = query.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/\D/g, "");
    return results.filter((row) => {
      if (filter.kind === "unread" && !row.unreadCount) return false;
      if (!query) return true;
      return [row.contactName, row.contactGreetingName, row.profileName, row.lastPreview].some((s) => s?.toLowerCase().includes(query)) ||
        (digits.length >= 3 && !row.phone.startsWith("bsuid:") && row.phone.includes(digits));
    });
  }, [results, status, search, filter]);
  // A deep link can point outside the currently loaded pages.
  const existing = results.find((row) => row._id === id);
  const deepLink = useQuery(api.inbox.conversation, id && !existing ? { conversationId: chatId(id) } : "skip");
  const current = existing ?? deepLink;
  const filtered = !!search.trim() || filter.kind !== "all";

  return (
    <div dir="rtl" className="wa h-full bg-wa-panel lg:grid lg:grid-cols-[minmax(340px,400px)_minmax(0,1fr)] xl:grid-cols-[440px_minmax(0,1fr)]">
      <div className={cx("flex h-full min-h-0 flex-col bg-wa-panel lg:border-e lg:border-wa-line", id && "hidden lg:flex")}>
        <header className="flex min-h-14 shrink-0 items-center px-4 pt-2 lg:min-h-[60px] lg:pt-0">
          <h1 className="text-[26px] leading-9 font-bold lg:text-[22px]">المحادثات</h1>
          {headerAction && <div className="ms-auto">{headerAction}</div>}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto pb-24 lg:pb-0">
          <div className="px-4 pt-1 lg:px-3">
            <div className="relative">
              <Search className="pointer-events-none absolute start-3.5 top-1/2 size-[18px] -translate-y-1/2 text-wa-2" aria-hidden />
              <input
                type="search"
                className="h-10 w-full rounded-full bg-wa-field ps-11 pe-4 text-[16px] text-wa-ink outline-none placeholder:text-wa-2 focus:bg-wa-panel focus:ring-2 focus:ring-wa lg:text-[15px]"
                placeholder="ابحث بالاسم أو الرقم"
                aria-label="بحث في المحادثات"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="mt-2.5 mb-1.5" role="toolbar" aria-label="تصفية المحادثات">
              <FadeRow>
                <WaChip active={filter.kind === "all"} onClick={() => setFilter({ kind: "all" })}>
                  الكل
                </WaChip>
                <WaChip active={filter.kind === "unread"} onClick={() => setFilter({ kind: "unread" })} count={unread || undefined}>
                  غير مقروءة
                </WaChip>
              </FadeRow>
            </div>
          </div>
          {conversations === undefined ? (
            <RowsSkeleton />
          ) : conversations.length === 0 ? (
            <EmptyState
              icon={<MessagesSquare className="size-6" />}
              title={filtered ? "لا نتائج" : "لا توجد محادثات بعد"}
              text={
                status !== "Exhausted" ? "لا توجد نتائج ضمن المحادثات المحمّلة."
                  : filter.kind === "unread" && !search.trim()
                  ? "قرأت كل الرسائل."
                  : filtered
                    ? "لا محادثة تطابق البحث أو التصفية."
                    : "تظهر هنا الرسائل الواردة إلى رقم الحساب."
              }
            />
          ) : (
            <ul>
              {conversations.map((c) => (
                <li key={c._id}>
                  {isAdmin ? (
                    <SwipeToDelete onDelete={() => setToDelete(c)}>
                      <ConversationRow c={c} active={c._id === id} onOpen={() => select(c._id)} />
                    </SwipeToDelete>
                  ) : (
                    <ConversationRow c={c} active={c._id === id} onOpen={() => select(c._id)} />
                  )}
                </li>
              ))}
            </ul>
          )}
          {(status === "CanLoadMore" || status === "LoadingMore") && (
            <div className="flex justify-center py-3">
              <Button variant="secondary" busy={status === "LoadingMore"} onClick={() => loadMore(100)}>
                {filtered ? "البحث في محادثات أقدم" : "تحميل المزيد"}
              </Button>
            </div>
          )}
        </div>
      </div>

      <div className={cx("h-full min-h-0", !id && "hidden lg:block")}>
        {id ? (
          current === undefined || !viewer ? (
            <div className="wa-wallpaper flex h-full items-center justify-center">
              <Spinner className="size-7 text-wa-2" />
            </div>
          ) : current ? (
            <ChatView
              c={current}
              viewer={viewer}
              onClose={() => select(null)}
              onDelete={isAdmin ? () => setToDelete(current) : undefined}
              allowTemplates={allowTemplates}
              messageActions={messageActions}
              renderContactDetails={renderContactDetails}
            />
          ) : (
            <div className="flex h-full flex-col bg-wa-backdrop lg:items-center lg:justify-center">
              <div className="flex flex-1 items-center justify-center">
                <EmptyState
                  icon={<MessagesSquare className="size-6" />}
                  title="المحادثة غير موجودة"
                  action={
                    <button type="button" onClick={() => select(null)} className="font-medium text-wa-deep">
                      كل المحادثات
                    </button>
                  }
                />
              </div>
            </div>
          )
        ) : (
          <div className="flex h-full flex-col items-center justify-center bg-wa-backdrop px-8 text-center">
            <span className="flex size-24 items-center justify-center rounded-full bg-wa-panel text-wa shadow-sm">
              <MessagesSquare className="size-11" strokeWidth={1.4} aria-hidden />
            </span>
            <p className="mt-6 text-[28px] leading-10 font-light text-wa-ink-2">محادثات واتساب</p>
            <p className="mt-2 max-w-md text-[15px] leading-6 text-wa-2">اختر محادثة من القائمة لقراءة رسائلها والرد عليها.</p>
          </div>
        )}
      </div>
      <ConfirmSheet
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        title="حذف المحادثة؟"
        danger
        confirmLabel="حذف"
        text={
          <>
            تُحذف محادثة <span className="font-medium text-ink">{toDelete && titleOf(toDelete)}</span> ورسائلها من التطبيق نهائيًا. لا يُحذف شيء من
            واتساب نفسه.
          </>
        }
        onConfirm={async () => {
          if (!toDelete) return;
          await run("del", () => deleteConversation({ conversationId: chatId(toDelete._id) }), "حُذفت المحادثة");
          if (toDelete._id === id) select(null);
        }}
      />
    </div>
  );
}

function RowsSkeleton() {
  return (
    <div aria-busy="true" aria-label="جارٍ التحميل">
      {Array.from({ length: 7 }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-3 py-3">
          <div className="skeleton size-12 !rounded-full" />
          <div className="flex-1 space-y-2.5">
            <div className="skeleton h-4" style={{ width: `${45 + ((i * 17) % 35)}%` }} />
            <div className="skeleton h-3 w-2/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

const SWIPE_WIDTH = 84;

/** WhatsApp-style: drag the row sideways to uncover a delete button behind it (touch screens; admins only). */
function SwipeToDelete({ children, onDelete }: { children: React.ReactNode; onDelete: () => void }) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; y: number; base: number; axis: "x" | "y" | null } | null>(null);
  const moved = useRef(false);
  // the page is right-to-left: the button sits at the left edge and the row slides right to uncover it
  const clamp = (v: number) => Math.max(0, Math.min(SWIPE_WIDTH, v));

  return (
    <div className="relative overflow-hidden">
      <button
        type="button"
        tabIndex={dx > 0 ? 0 : -1}
        aria-hidden={dx === 0}
        onClick={() => {
          setDx(0);
          onDelete();
        }}
        className="absolute inset-y-0 left-0 flex flex-col items-center justify-center gap-0.5 bg-[#ea0038] text-[12px] font-semibold text-white"
        style={{ width: SWIPE_WIDTH }}
      >
        <Trash2 className="size-5" aria-hidden />
        حذف
      </button>
      <div
        className={cx("relative bg-wa-panel", !dragging && "transition-transform duration-200")}
        style={{ transform: `translateX(${dx}px)`, touchAction: "pan-y" }}
        onTouchStart={(e) => {
          const t = e.touches[0];
          start.current = { x: t.clientX, y: t.clientY, base: dx, axis: null };
          moved.current = false;
        }}
        onTouchMove={(e) => {
          const s = start.current;
          if (!s) return;
          const t = e.touches[0];
          const mx = t.clientX - s.x;
          const my = t.clientY - s.y;
          if (!s.axis) {
            if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
            s.axis = Math.abs(mx) > Math.abs(my) ? "x" : "y";
          }
          if (s.axis !== "x") return;
          moved.current = true;
          setDragging(true);
          setDx(clamp(s.base + mx));
        }}
        onTouchEnd={() => {
          if (start.current?.axis === "x") setDx((v) => (v > SWIPE_WIDTH / 2 ? SWIPE_WIDTH : 0));
          start.current = null;
          setDragging(false);
        }}
        onClickCapture={(e) => {
          // a swipe is not a tap, and a tap on an open row only closes it
          if (moved.current || dx > 0) {
            e.preventDefault();
            e.stopPropagation();
            moved.current = false;
            setDx(0);
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}

/* ---------------- Chat list ---------------- */

const PREVIEW_ICON: Record<string, LucideIcon> = {
  "صورة": Camera,
  "فيديو": Video,
  "رسالة صوتية": Mic,
  "مقطع صوتي": Headphones,
  "مستند": FileText,
  "ملصق": Sticker,
  "موقع": MapPin,
  "جهة اتصال": User,
};

/** The stored preview marks a file as "[صورة] caption": WhatsApp shows a small icon and the caption (or the kind). */
function previewParts(text: string | undefined): { Icon?: LucideIcon; text: string } {
  const m = /^\[([^\]]+)\]\s*(.*)$/.exec(text ?? "");
  if (!m || !PREVIEW_ICON[m[1]]) return { text: text ?? "" };
  return { Icon: PREVIEW_ICON[m[1]], text: m[2] || m[1] };
}

/** A row like WhatsApp's chat list: picture, name, time, the last message with its ticks, unread count. */
function ConversationRow({ c, active, onOpen }: { c: Conversation; active: boolean; onOpen: () => void }) {
  const unread = c.unreadCount > 0;
  const { Icon, text } = previewParts(c.lastPreview);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={active ? "page" : undefined}
      className={cx("flex w-full items-stretch ps-3 text-start", active ? "lg:bg-wa-field" : "hover:bg-wa-hover")}
    >
      <span className="flex shrink-0 items-center pe-3">
        <WaAvatar className="size-[50px]" />
      </span>
      <span className="flex min-h-[74px] min-w-0 flex-1 flex-col justify-center border-b border-wa-line py-2.5 pe-4">
        <span className="flex items-baseline gap-2">
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className={cx("min-w-0 truncate text-[17px] leading-6 lg:text-[16px]", unread && "font-semibold")}>{titleOf(c)}</span>
            {!c.contactId && <span className="shrink-0 rounded bg-wa-field px-1.5 text-[11px] leading-[18px] text-wa-icon">غير محفوظ</span>}
            {c.contactIsTest && <span className="shrink-0 rounded bg-brass-soft px-1.5 text-[11px] leading-[18px] text-brass-ink">تجربة</span>}
          </span>
          <span className={cx("shrink-0 text-[12px] leading-4", unread ? "font-medium text-wa" : "text-wa-2")}>
            {c.lastMessageAt ? formatStamp(c.lastMessageAt) : ""}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-2">
          <span className={cx("flex min-w-0 flex-1 items-center gap-1 text-[14.5px] leading-5", unread ? "text-wa-ink-2" : "text-wa-2")}>
            {c.lastDirection === "out" && isOutState(c.lastStatus) && <Ticks state={c.lastStatus} />}
            {Icon && <Icon className="size-4 shrink-0" aria-hidden />}
            <span className="truncate">{text || " "}</span>
          </span>
          {unread && (
            <span
              className="min-w-5 shrink-0 rounded-full bg-wa px-1.5 text-center text-[12px] leading-5 font-semibold text-on-wa tabular-nums"
              aria-label={`${c.unreadCount} غير مقروءة`}
            >
              {c.unreadCount}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
