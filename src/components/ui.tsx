import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
  type RefObject,
  type TextareaHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ChevronDown, Loader2, X } from "lucide-react";
import { cx } from "../lib/format";
import { TONE_CLASS, TONE_DOT, type Tone } from "../lib/labels";

/* ---------- Buttons ---------- */

type Variant = "primary" | "secondary" | "ghost" | "danger" | "dangerSolid" | "quiet";
const VARIANT: Record<Variant, string> = {
  primary: "bg-pine text-on-pine hover:bg-pine-deep active:bg-pine-deep disabled:bg-pine/45",
  secondary:
    "bg-surface text-ink border border-line-strong hover:border-pine/50 hover:bg-pine-soft/40 disabled:text-muted",
  ghost: "text-pine hover:bg-pine-soft disabled:text-muted",
  quiet: "text-ink-2 hover:bg-sunk disabled:text-muted",
  danger: "bg-surface text-no border border-no/35 hover:bg-no-soft disabled:opacity-50",
  dangerSolid: "bg-no-solid text-white hover:bg-no-solid-deep disabled:bg-no-solid/40",
};

export function Button({
  variant = "primary",
  size = "md",
  busy,
  icon,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: "md" | "sm" | "lg";
  busy?: boolean;
  icon?: ReactNode;
}) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-medium transition-colors select-none active:enabled:scale-[0.98]",
        size === "lg" && "min-h-13 px-6 text-[17px]",
        size === "md" && "min-h-12 px-4.5 text-[15px]",
        size === "sm" && "min-h-11 px-3.5 text-[14px]",
        VARIANT[variant],
        className,
      )}
    >
      {busy ? <Loader2 className="size-[18px] animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  children,
  className,
  tone = "quiet",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; tone?: "quiet" | "danger" }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={cx(
        "inline-flex size-11 shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-40",
        tone === "quiet" ? "text-ink-2 hover:bg-sunk" : "text-no hover:bg-no-soft",
        className,
      )}
    >
      {children}
    </button>
  );
}

/* ---------- Badges & chips ---------- */

export function Badge({ tone, children, dot, className }: { tone: Tone; children: ReactNode; dot?: boolean; className?: string }) {
  return (
    <span
      className={cx(
        "inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[13px] font-medium leading-6 whitespace-nowrap",
        TONE_CLASS[tone],
        className,
      )}
    >
      {dot && <span className={cx("size-1.5 rounded-full", TONE_DOT[tone])} aria-hidden />}
      {children}
    </span>
  );
}

export function Chip({
  active,
  children,
  onClick,
  count,
}: {
  active: boolean;
  children: ReactNode;
  onClick: () => void;
  count?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[14px] whitespace-nowrap transition-colors",
        active
          ? "border-pine bg-pine text-on-pine"
          : "border-line-strong bg-surface text-ink-2 hover:border-pine/50",
      )}
    >
      {children}
      {count !== undefined && (
        <span className={cx("num text-[12px]", active ? "text-on-pine/80" : "text-muted")}>{count}</span>
      )}
    </button>
  );
}

/** Sideways-scrolling chips; the far edge fades so it is clear the row continues. */
export function FadeRow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        "-me-4 min-w-0 overflow-x-auto pe-4 [mask-image:linear-gradient(to_right,rgba(0,0,0,0.3)_0,black_88px)] [scrollbar-width:none] lg:me-0 lg:pe-0",
        className,
      )}
    >
      <div className="flex w-max gap-2 pb-1">{children}</div>
    </div>
  );
}

/** Horizontally scrolling chip row that bleeds to the screen edge on phones. */
export function ChipRow({ children }: { children: ReactNode }) {
  return (
    <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] lg:mx-0 lg:px-0">
      <div className="flex w-max gap-2 pb-1 lg:w-auto lg:flex-wrap">{children}</div>
    </div>
  );
}

/* ---------- Layout bits ---------- */

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pt-6 pb-4 lg:pt-8 lg:pb-6">
      <div className="min-w-0">
        <h1 className="page-title">{title}</h1>
        {sub && <div className="mt-1 text-sm text-muted">{sub}</div>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cx("rounded-card border border-line bg-surface", className)}>{children}</section>;
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx("size-5 animate-spin text-pine", className)} aria-label="جارٍ التحميل" />;
}

export function ListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="workspace-list" aria-busy="true" aria-label="جارٍ التحميل">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-4">
          <div className="skeleton size-10 rounded-full" />
          <div className="flex-1 space-y-2">
            <div className="skeleton h-4" style={{ width: `${55 + ((i * 17) % 35)}%` }} />
            <div className="skeleton h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  text,
  action,
}: {
  icon: ReactNode;
  title: string;
  text?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <div className="mb-4 flex size-14 items-center justify-center rounded-full bg-pine-soft text-pine">{icon}</div>
      <p className="text-[17px] font-semibold text-ink">{title}</p>
      {text && <p className="mt-1 max-w-sm text-[15px] text-muted">{text}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center rounded-card border border-no/25 bg-no-soft/50 px-6 py-10 text-center">
      <AlertTriangle className="mb-3 size-7 text-no" aria-hidden />
      <p className="text-[16px] font-semibold text-ink">تعذّر عرض هذه الصفحة</p>
      <p className="mt-1 max-w-sm text-[14px] text-ink-2">{text}</p>
      {onRetry && (
        <Button variant="secondary" size="sm" className="mt-4" onClick={onRetry}>
          إعادة المحاولة
        </Button>
      )}
    </div>
  );
}

/* ---------- Form controls ---------- */

/** Grows with its content (JS, so it also works where CSS field-sizing does not). */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string, maxPx = 420) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    const h = Math.min(el.scrollHeight + 2, maxPx);
    el.style.height = `${h}px`;
    el.style.overflowY = el.scrollHeight + 2 > maxPx ? "auto" : "hidden";
  }, [ref, value, maxPx]);
}

export function AutoTextarea({
  value,
  className,
  maxPx,
  ...rest
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value"> & { value: string; maxPx?: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(ref, value, maxPx);
  return <textarea ref={ref} rows={1} value={value} className={cx("field resize-none", className)} {...rest} />;
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-11 min-w-14 shrink-0 items-center justify-center disabled:opacity-50"
    >
      <span
        className={cx(
          "relative inline-block h-7 w-12 rounded-full transition-colors",
          checked ? "bg-pine" : "bg-line-strong",
        )}
      >
        <span
          className={cx(
            "absolute top-1 size-5 rounded-full bg-white shadow-sm transition-all",
            checked ? "start-6" : "start-1",
          )}
        />
      </span>
    </button>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="label">
        {label}
      </label>
      {children(id)}
      {error ? <p className="mt-1 text-[13px] text-no">{error}</p> : hint ? <p className="hint">{hint}</p> : null}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string }>;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-xl bg-sunk p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            "min-h-10 flex-1 rounded-lg px-2 text-[14px] transition-colors",
            value === o.value ? "bg-pine-soft font-semibold text-pine-ink ring-1 ring-pine ring-inset" : "text-ink-2",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ---------- Sheet (bottom sheet on phone, dialog on desktop) ---------- */

export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
  subtitle,
  scrollKey,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** a second line in the fixed header, e.g. a phone number under a name */
  subtitle?: ReactNode;
  /** change it to scroll the body back to the top (e.g. when new content replaces old) */
  scrollKey?: number;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // The latest onClose without making it a dependency: callers pass a new function on every render,
  // and re-running this effect would move focus to the panel and close the phone keyboard mid-typing.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", onKey);
    // always open at the top
    panel.current?.focus({ preventScroll: true });
    if (body.current) body.current.scrollTop = 0;
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  useEffect(() => {
    if (body.current) body.current.scrollTo({ top: 0, behavior: "smooth" });
  }, [scrollKey]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-6">
      <div className="anim-fade absolute inset-0 bg-scrim" onClick={onClose} aria-hidden />
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cx(
          "anim-sheet relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-sheet bg-surface shadow-2xl outline-none md:rounded-sheet",
          wide ? "md:max-w-2xl" : "md:max-w-lg",
        )}
      >
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-line-strong md:hidden" aria-hidden />
        <div className="relative z-10 flex shrink-0 items-start justify-between gap-2 border-b border-line bg-surface px-5 pt-3 pb-3 after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-4 after:bg-linear-to-b after:from-surface after:from-50% after:to-transparent md:pt-5">
          <div className="min-w-0 pt-1.5">
            <h2 className="text-[19px] leading-7 font-bold [overflow-wrap:anywhere]">{title}</h2>
            {subtitle && <p className="mt-0.5 text-[14px] leading-6 text-muted">{subtitle}</p>}
          </div>
          <IconButton label="إغلاق" onClick={onClose} className="-me-2 shrink-0">
            <X className="size-5" />
          </IconButton>
        </div>
        <div ref={body} className="min-h-0 flex-1 scroll-py-4 overflow-y-auto overscroll-contain px-5 pt-4 pb-5">
          {children}
        </div>
        {footer && <div className="shrink-0 border-t border-line px-5 pt-3 pb-[calc(0.875rem+env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Confirmation with a clear consequence line. `phrase` makes the user type it to proceed. */
export function ConfirmSheet({
  open,
  onClose,
  title,
  text,
  confirmLabel,
  danger,
  phrase,
  disabled,
  onConfirm,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  text: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  phrase?: string;
  disabled?: boolean;
  onConfirm: (typed: string) => Promise<unknown> | void;
  children?: ReactNode;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) setTyped("");
  }, [open]);
  const ok = !phrase || typed.trim() === phrase;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <div className="flex gap-2">
          <Button
            variant={danger ? "dangerSolid" : "primary"}
            className="flex-1"
            disabled={disabled || !ok}
            busy={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(typed.trim());
                onClose();
              } catch {
                // the caller shows the toast; keep the sheet open
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            إلغاء
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-[15px] leading-7 text-ink-2">
        <div>{text}</div>
        {children}
        {phrase && (
          <Field label={`اكتب «${phrase}» للمتابعة`}>
            {(id) => (
              <input
                id={id}
                className="field"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
              />
            )}
          </Field>
        )}
      </div>
    </Sheet>
  );
}

/* ---------- Errors ---------- */

/**
 * A failure explained in plain Arabic. Meta's code and English text stay behind a small
 * "تفاصيل تقنية" disclosure for whoever needs them.
 */
export function ErrorNote({
  arabic,
  code,
  raw,
  tone = "no",
  className,
  defaultOpen,
}: {
  arabic: string;
  code?: string | number;
  raw?: string;
  tone?: "no" | "warn" | "wait";
  className?: string;
  defaultOpen?: boolean;
}) {
  const technical = raw && raw !== arabic ? raw : undefined;
  return (
    <div
      className={cx(
        "rounded-lg px-3 py-2 text-[13px] leading-5",
        tone === "no" ? "bg-no-soft text-no" : tone === "warn" ? "bg-warn-soft text-warn" : "bg-sunk text-ink-2",
        className,
      )}
    >
      <p>{arabic}</p>
      {(code !== undefined || technical) && (
        <details className="mt-1" open={defaultOpen}>
          <summary className="group inline-flex min-h-8 cursor-pointer list-none items-center gap-1 text-[12px] font-medium underline decoration-dotted underline-offset-4 opacity-85 select-none [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" aria-hidden />
            تفاصيل تقنية
          </summary>
          <p dir="ltr" className="pb-1 text-left text-[12px] leading-5 opacity-90 [overflow-wrap:anywhere]">
            {code !== undefined && <span className="font-semibold">#{code} </span>}
            {technical}
          </p>
        </details>
      )}
    </div>
  );
}

/* ---------- Bars ---------- */

export function StackBar({
  parts,
  total,
  className,
  label,
}: {
  parts: Array<{ value: number; className: string }>;
  total: number;
  className?: string;
  label?: string;
}) {
  return (
    <div className={cx("flex h-2 w-full overflow-hidden rounded-full bg-sunk", className)} role="img" aria-label={label}>
      {total > 0 &&
        parts.map((p, i) =>
          p.value > 0 ? <div key={i} className={p.className} style={{ width: `${(p.value / total) * 100}%` }} /> : null,
        )}
    </div>
  );
}

export function Avatar({ name, className }: { name: string; className?: string }) {
  const letter = name.trim().replace(/^ال/, "").charAt(0) || "؟";
  return (
    <span
      className={cx(
        "inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-pine-soft text-[16px] font-semibold text-pine",
        className,
      )}
      aria-hidden
    >
      {letter}
    </span>
  );
}

/**
 * An email address, left-to-right, that may only wrap before the "@" (never one stray letter
 * on a new line). Sits on the right edge like the Arabic text around it.
 */
export function EmailText({ email, className }: { email: string; className?: string }) {
  const at = email.indexOf("@");
  return (
    <span dir="ltr" className={cx("inline-block max-w-full text-right [overflow-wrap:anywhere]", className)}>
      {at > 0 ? (
        <>
          {email.slice(0, at)}
          <wbr />
          {email.slice(at)}
        </>
      ) : (
        email
      )}
    </span>
  );
}
