import type { ReactNode } from "react";
import { Copy, ExternalLink, FileText, Form, ImageIcon, List, MapPin, Phone, Play, Reply } from "lucide-react";
import { cx, NAME_TOKEN } from "../lib/format";
import type { ButtonType, Template, TemplateHeader } from "../lib/types";
import { exampleContact, personalize } from "../../convex/lib/templates";

/** Body text with the contact-name variable shown as a highlighted name (or a chip when no name is given). */
export function BodyWithName({ body, name }: { body: string; name?: string }) {
  const parts = body.split(NAME_TOKEN);
  const out: ReactNode[] = [];
  parts.forEach((p, i) => {
    out.push(<span key={`t${i}`}>{p}</span>);
    if (i < parts.length - 1)
      out.push(
        name ? (
          <mark key={`n${i}`} className="bg-transparent whitespace-nowrap font-semibold text-inherit">
            {name}
          </mark>
        ) : (
          <NameChip key={`n${i}`} />
        ),
      );
  });
  return <>{out}</>;
}

export function NameChip() {
  return (
    <span className="mx-px inline-flex items-center rounded bg-brass-soft px-0.5 leading-6 whitespace-nowrap text-brass-ink ring-1 ring-brass/50">
      «اسم المستلم»
    </span>
  );
}

/**
 * Message text as WhatsApp shows it, but tidy: a run of blank lines becomes one paragraph gap
 * (not two or three empty lines), single line breaks stay. `after` rides at the end of the last
 * line (the time and ticks, which WhatsApp tucks into the last line when there is room).
 */
export function MessageText({ body, name, className, after }: { body: string; name?: string; className?: string; after?: ReactNode }) {
  const paras = body
    .replace(/\r\n/g, "\n")
    .split(/\n[ \t]*\n+/)
    .map((p) => p.replace(/^\n+|\n+$/g, ""))
    .filter((p) => p.trim() !== "");
  return (
    <span className={cx("block space-y-2", className)}>
      {paras.map((p, i) => (
        <span key={i} className="block whitespace-pre-wrap">
          <BodyWithName body={p} name={name} />
          {i === paras.length - 1 && after}
        </span>
      ))}
    </span>
  );
}

/** The little tail at a bubble's top outer corner. Incoming bubbles sit on the right (the page reads right to left). */
export function BubbleTail({ side, className }: { side: "in" | "out"; className?: string }) {
  return (
    <svg
      viewBox="0 0 8 13"
      width="8"
      height="13"
      aria-hidden
      className={cx("absolute top-0", side === "in" ? "-right-2 text-bubble-in" : "-left-2 -scale-x-100 text-bubble-out", className)}
    >
      <path d="M0 1h5.2c1.8 0 2.4 1.2 1.3 2.6L0 12.2z" fill="#0b141a" opacity="0.13" />
      <path d="M0 0h5.2c1.8 0 2.4 1.2 1.3 2.6L0 11.2z" fill="currentColor" />
    </svg>
  );
}

const BUTTON_ICON: Record<ButtonType, typeof Reply> = { QUICK_REPLY: Reply, URL: ExternalLink, PHONE_NUMBER: Phone, COPY_CODE: Copy, FLOW: Form };
/** WhatsApp writes the copy-code button's label itself. */
export const COPY_CODE_LABEL = "نسخ الرمز";

/**
 * Template buttons as WhatsApp draws them: rows inside the bubble, under a hairline, each with its kind's
 * icon. More than three: the first two, then «عرض كل الخيارات», as WhatsApp does.
 */
export function BubbleButtons({ buttons, types, muted }: { buttons: string[]; types?: ButtonType[]; muted?: boolean }) {
  const rows = buttons.map((text, i) => ({ text, type: types?.[i] ?? "QUICK_REPLY" }));
  const shown = rows.length > 3 ? rows.slice(0, 2) : rows;
  const row = "flex min-h-11 items-center justify-center gap-1.5 border-t border-wa-rule px-2 text-[15px] font-medium text-wa-link select-none";
  return (
    <span className={cx("clear-both -mb-1 block pt-2", muted && "opacity-50 grayscale")}>
      {shown.map((b, i) => {
        const Icon = BUTTON_ICON[b.type];
        return (
          <span key={i} className={row}>
            <Icon className="size-4 shrink-0" aria-hidden />
            <span className="truncate">{b.type === "COPY_CODE" ? b.text || COPY_CODE_LABEL : b.text || "نص الزر"}</span>
          </span>
        );
      })}
      {rows.length > 3 && (
        <span className={row}>
          <List className="size-4 shrink-0" aria-hidden />
          <span className="truncate">عرض كل الخيارات</span>
        </span>
      )}
    </span>
  );
}

/** What a template shows above its body, with the link to its file when there is one. */
export type BubbleHeader = TemplateHeader & { url?: string | null };

/** A place as WhatsApp previews it: a drawn map stand-in, the name and the address. */
export function MapStandIn({ name, address, className }: { name?: string; address?: string; className?: string }) {
  return (
    <span className={cx("block overflow-hidden rounded-md bg-wa-tint", className)}>
      <span
        className="relative block h-[104px]"
        style={{
          background:
            "linear-gradient(118deg, transparent 44%, #fff 44%, #fff 50%, transparent 50%), linear-gradient(24deg, transparent 62%, #fff 62%, #fff 66%, transparent 66%), linear-gradient(90deg, #cfe8c9 0, #cfe8c9 22%, transparent 22%), #e8e4dc",
        }}
        aria-hidden
      >
        <MapPin className="absolute top-1/2 left-1/2 size-9 -translate-x-1/2 -translate-y-[70%] fill-[#ea4335] text-white" strokeWidth={1.5} />
      </span>
      {(name || address) && (
        <span className="block px-2.5 py-2">
          {name && <span className="block text-[15px] leading-5 font-medium">{name}</span>}
          {address && <span className="mt-0.5 block text-[13px] leading-5 text-wa-2">{address}</span>}
        </span>
      )}
    </span>
  );
}

function HeaderPart({ h, name }: { h: BubbleHeader; name?: string }) {
  if (h.format === "TEXT") {
    return (
      <span className="mb-1 block text-[15.5px] leading-[22px] font-bold text-wa-ink [overflow-wrap:anywhere]">
        {h.text?.trim() ? <BodyWithName body={h.text} name={name} /> : <span className="font-normal text-wa-2">نص العنوان</span>}
      </span>
    );
  }
  const box = "-mx-1.5 -mt-0.5 mb-1.5 block overflow-hidden rounded-md";
  if (h.format === "IMAGE") {
    return h.url ? (
      <span className={box}>
        <img src={h.url} alt="صورة العنوان" className="block max-h-[260px] w-full bg-wa-tint object-cover" />
      </span>
    ) : (
      <span className={cx(box, "flex h-36 items-center justify-center bg-wa-tint text-wa-2")}>
        <ImageIcon className="size-9" strokeWidth={1.5} aria-label="صورة" />
      </span>
    );
  }
  if (h.format === "VIDEO") {
    return (
      <span className={cx(box, "relative flex h-40 items-center justify-center bg-[#1f2c33]")}>
        {h.url && <video src={h.url} muted playsInline preload="metadata" className="absolute inset-0 size-full object-cover" />}
        <span className="relative flex size-12 items-center justify-center rounded-full bg-black/45 text-white">
          <Play className="size-6 translate-x-px fill-white" aria-label="فيديو" />
        </span>
      </span>
    );
  }
  if (h.format === "DOCUMENT") {
    return (
      <span className={cx(box, "flex items-center gap-2.5 bg-wa-tint px-3 py-3")}>
        <span className="flex h-10 w-8 shrink-0 items-center justify-center rounded bg-[#e2533f] text-[10px] font-bold text-white">PDF</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] leading-5 text-wa-ink" dir="auto">
            {h.filename || "ملف PDF"}
          </span>
          <span className="block text-[12px] text-wa-2">مستند</span>
        </span>
        <FileText className="size-5 shrink-0 text-wa-2" aria-hidden />
      </span>
    );
  }
  return <MapStandIn name={h.location?.name} address={h.location?.address} className={box} />;
}

/** A WhatsApp-style message as the contact will see it. */
export function WaBubble({
  body,
  name,
  buttons,
  buttonTypes,
  header,
  footer,
  time = "9:41 م",
  className,
}: {
  body: string;
  name?: string;
  buttons?: string[];
  buttonTypes?: ButtonType[];
  header?: BubbleHeader;
  footer?: string;
  time?: string;
  className?: string;
}) {
  const stamp = <span className="float-left mt-[7px] mr-3 -mb-[3px] text-xs leading-4 font-medium text-wa-ink-2">{time}</span>;
  return (
    <div className={cx("wa max-w-[19rem] pr-2", className)}>
      <div className="relative flow-root rounded-lg rounded-tr-none bg-bubble-in px-[9px] pt-1.5 pb-2 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
        <BubbleTail side="in" />
        {header && <HeaderPart h={header} name={name} />}
        <div className="text-[15.5px] leading-[22px] text-wa-ink [overflow-wrap:anywhere]">
          {body.trim() ? (
            <MessageText body={body} name={name} after={footer ? undefined : stamp} />
          ) : (
            <span className="text-wa-2">
              نص الرسالة يظهر هنا{footer ? null : stamp}
            </span>
          )}
        </div>
        {footer && (
          <span className="mt-1 block text-sm leading-5 text-wa-ink-2 [overflow-wrap:anywhere]">
            {footer}
            {stamp}
          </span>
        )}
        {buttons && buttons.length > 0 && <BubbleButtons buttons={buttons} types={buttonTypes} />}
      </div>
    </div>
  );
}

/** A template as the contact will see it: header, body (with `name`, or the given rendered body), footer, buttons. */
export function TemplateBubble({
  t,
  name,
  body,
  header,
  className,
}: {
  t: Pick<Template, "bodyText" | "buttons" | "header" | "headerUrl" | "footer" | "cards" | "cardUrls"> & { language?: string };
  name?: string;
  /** the body already filled in for one contact */
  body?: string;
  /** the text header already filled in for one contact */
  header?: string;
  className?: string;
}) {
  return (
    <>
    <WaBubble
      className={className}
      body={body ?? personalize(t, NAME_TOKEN, exampleContact(t)).body}
      name={name}
      header={t.header && { ...t.header, url: t.headerUrl, ...(header !== undefined && t.header.format === "TEXT" ? { text: header } : {}) }}
      footer={t.footer}
      buttons={t.buttons.map((x) => x.text)}
      buttonTypes={t.buttons.map((x) => x.type ?? "QUICK_REPLY")}
    />
    {!!t.cards?.length && (
      <div className="mt-2 flex snap-x gap-2 overflow-x-auto pb-1 pe-2">
        {t.cards.map((c, i) => (
          <div key={i} className="w-[82%] max-w-64 shrink-0 snap-start overflow-hidden rounded-lg bg-bubble-in text-sm text-wa-ink">
            {t.cardUrls?.[i] ? <img className="aspect-[1.9] w-full object-cover" src={t.cardUrls[i]!} alt={c.text} /> :
              <div className="grid aspect-[1.9] place-items-center bg-sunk"><ImageIcon className="size-6 text-muted" /></div>}
            <p className="p-2 [overflow-wrap:anywhere]">{c.text || "نص البطاقة"}</p>
            <div className="truncate border-t border-wa-rule p-2 text-center text-wa-link">{c.button || "فتح الرابط"}</div>
          </div>
        ))}
      </div>
    )}
    </>
  );
}

/** The chat wallpaper behind previews. */
export function ChatBackdrop({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("wa-wallpaper rounded-card p-4 pe-5", className)}>{children}</div>;
}
