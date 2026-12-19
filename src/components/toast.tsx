import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, AlertCircle, X } from "lucide-react";
import { ConvexError } from "convex/values";
import { errorText } from "../lib/errors";
import { cx } from "../lib/format";
import type { SendOutcome } from "../lib/types";

type ToastItem = { id: number; kind: "ok" | "error"; text: string };
type ToastApi = { ok(text: string): void; error(e: unknown): void };

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (kind: ToastItem["kind"], text: string) => {
      const id = ++seq.current;
      setItems((xs) => [...xs.slice(-2), { id, kind, text }]);
      window.setTimeout(() => dismiss(id), kind === "error" ? 7000 : 3500);
    },
    [dismiss],
  );
  const api = useMemo<ToastApi>(
    () => ({ ok: (t) => push("ok", t), error: (e) => push("error", errorText(e)) }),
    [push],
  );
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        className="pointer-events-none fixed inset-x-0 bottom-[calc(76px+env(safe-area-inset-bottom))] z-[60] flex flex-col items-center gap-2 px-4 lg:bottom-6"
        aria-live="polite"
      >
        {items.map((t) => (
          <div
            key={t.id}
            role={t.kind === "error" ? "alert" : "status"}
            className={cx(
              "anim-sheet pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-2xl px-4 py-3 text-[15px] shadow-lg",
              t.kind === "ok" ? "bg-toast text-white" : "bg-no-solid text-white",
            )}
          >
            {t.kind === "ok" ? (
              <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-[#9fd8b4]" aria-hidden />
            ) : (
              <AlertCircle className="mt-0.5 size-5 shrink-0" aria-hidden />
            )}
            <p className="min-w-0 flex-1 leading-6">{t.text}</p>
            <button
              type="button"
              aria-label="إغلاق"
              onClick={() => dismiss(t.id)}
              className="-m-2 inline-flex size-10 shrink-0 items-center justify-center rounded-lg opacity-80 hover:opacity-100"
            >
              <X className="size-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** Arabic sentence for a send that did not go out cleanly, or null when it was sent. */
export function sendProblem(r: SendOutcome): string | null {
  const reason = r.errorArabic ?? (r.errorMessage && /[\u0600-\u06FF]/.test(r.errorMessage) ? r.errorMessage : undefined);
  const why = reason ? `: ${reason}` : "";
  switch (r.status) {
    case "accepted":
    case "held":
    case "sent":
      return null;
    case "blocked":
      return `الرسالة محجوبة ولم تُرسل${why}`;
    case "failed":
      return r.rateLimited ? `تجاوزنا حد الإرسال لدى واتساب. انتظر قليلًا ثم حاول${why}` : `فشل إرسال الرسالة${why}`;
    case "uncertain":
      return "لا نعرف إن وصلت الرسالة إلى واتساب. راجع حالتها في المحادثة قبل أن تعيد الإرسال.";
  }
}

export function useToast(): ToastApi {
  const t = useContext(ToastContext);
  if (!t) throw new Error("ToastProvider missing");
  return t;
}

/**
 * Wraps an async call: tracks busy state, shows the server's Arabic error as a toast,
 * and an optional success toast. Re-throws so callers (e.g. ConfirmSheet) can stay open.
 */
export function useRun() {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(
    async <T,>(key: string, fn: () => Promise<T>, okText?: string): Promise<T> => {
      setBusy(key);
      try {
        const r = await fn();
        if (okText) toast.ok(okText);
        return r;
      } catch (e) {
        toast.error(e);
        throw e;
      } finally {
        setBusy(null);
      }
    },
    [toast],
  );
  /** Same as run, for event handlers: the error toast is enough, nothing is re-thrown. */
  const act = useCallback(
    <T,>(key: string, fn: () => Promise<T>, okText?: string) => {
      run(key, fn, okText).catch(() => {});
    },
    [run],
  );
  /** Shows the right toast for a single-send result. */
  const report = useCallback(
    (r: SendOutcome, okText: string) => {
      const problem = sendProblem(r);
      if (problem) toast.error(new ConvexError(problem));
      else toast.ok(r.status === "held" ? "الرسالة قيد المراجعة لدى واتساب" : r.status === "accepted" ? "قبل واتساب الرسالة وبانتظار الإرسال" : okText);
    },
    [toast],
  );
  return { run, act, busy, report };
}
