// The parts of a template around its body: the header (text, picture, video, PDF or place), the footer,
// and every kind of button WhatsApp offers (quick reply, link, call, copy code).
import { useRef, useState, type ReactNode } from "react";
import { ChevronDown, Copy, ExternalLink, FileText, Form, ImageIcon, MapPin, Phone, Plus, Reply, Type, UserRound, Video, X } from "lucide-react";
import { Button, Field, IconButton, Panel, Spinner } from "../components/ui";
import { ConfirmSheet } from "../components/ui";
import { useRun } from "../components/toast";
import { useTemplateActions } from "./TemplateData";
import { sizeText } from "../components/MessageMedia";
import { COPY_CODE_LABEL } from "../components/WaBubble";
import { cx, NAME_TOKEN } from "../lib/format";
import { FOOTER_MAX, HEADER_MEDIA, HEADER_TEXT_MAX, MAX_BUTTONS, MAX_URL_BUTTONS, CONTACT_FIELDS, type TemplateCard } from "../../convex/lib/templates";
import type { ButtonType, HeaderFormat, MetaCategory, TemplateButton, TemplateHeader } from "../lib/types";

/** The contact-name variable as the editor shows it (non-breaking space: the token never splits). */
export const EDIT_TOKEN = "«اسم المستلم»";
export const FIELD_TOKENS = Object.entries(CONTACT_FIELDS).map(([key, { label }]) => ({
  token: `{{${key}}}`, label, shown: `«${label.replaceAll(" ", "\u00a0")}»`,
}));
export const toEditor = (text: string) => FIELD_TOKENS.reduce((s, t) => s.replaceAll(t.token, t.shown), text.replaceAll(NAME_TOKEN, EDIT_TOKEN));
export const fromEditor = (text: string) => FIELD_TOKENS.reduce((s, t) => s.replaceAll(t.shown, t.token).replaceAll("«" + t.label + "»", t.token), text.replaceAll(EDIT_TOKEN, NAME_TOKEN).replaceAll("«اسم المستلم»", NAME_TOKEN));
const chars = (s: string) => [...s].length;

export const HEADER_LABEL: Record<HeaderFormat | "NONE", string> = {
  NONE: "بدون",
  TEXT: "نص",
  IMAGE: "صورة",
  VIDEO: "فيديو",
  DOCUMENT: "مستند",
  LOCATION: "موقع",
};
const HEADER_ICON: Record<HeaderFormat, typeof Type> = { TEXT: Type, IMAGE: ImageIcon, VIDEO: Video, DOCUMENT: FileText, LOCATION: MapPin };

export const BUTTON_TYPE_LABEL: Record<ButtonType, string> = {
  FLOW: "نموذج واتساب",
  QUICK_REPLY: "رد سريع",
  URL: "فتح رابط",
  PHONE_NUMBER: "اتصال",
  COPY_CODE: "نسخ رمز",
};
export const BUTTON_TYPE_ICON: Record<ButtonType, typeof Reply> = { QUICK_REPLY: Reply, URL: ExternalLink, PHONE_NUMBER: Phone, COPY_CODE: Copy, FLOW: Form };
export const buttonKind = (b: Pick<TemplateButton, "type">): ButtonType => b.type ?? "QUICK_REPLY";

/** "24.7136, 46.6753", or a Google Maps link that carries the coordinates. Null when none can be read. */
export function parseCoords(text: string): { latitude: number; longitude: number } | null {
  let t = text.trim();
  try {
    t = decodeURIComponent(t);
  } catch {
    // keep it as typed
  }
  const num = "(-?\\d{1,3}(?:\\.\\d+)?)";
  const m =
    t.match(new RegExp(`@${num},\\s*${num}`)) ??
    t.match(new RegExp(`[?&](?:q|query|ll|destination|center)=${num},\\s*${num}`)) ??
    t.match(new RegExp(`^${num}\\s*[,،]\\s*${num}$`));
  if (!m) return null;
  const latitude = Number(m[1]);
  const longitude = Number(m[2]);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

function Counter({ value, max }: { value: string; max: number }) {
  const n = chars(value);
  return <span className={cx("num text-[12px]", n > max ? "font-semibold text-no" : "text-muted")}>{`${n}/${max}`}</span>;
}

/* ---------------- Header ---------------- */

const MEDIA_ACCEPT: Record<"IMAGE" | "VIDEO" | "DOCUMENT", string> = {
  IMAGE: "image/jpeg,image/png",
  VIDEO: "video/mp4,video/3gpp",
  DOCUMENT: "application/pdf",
};
const MEDIA_HINT: Record<"IMAGE" | "VIDEO" | "DOCUMENT", string> = {
  IMAGE: "JPG أو PNG، حتى 5 م.ب. تظهر أعلى الرسالة بعرضها كاملًا.",
  VIDEO: "MP4، حتى 16 م.ب.",
  DOCUMENT: "PDF، حتى 20 م.ب. يصل المستلم ملفًا يفتحه أو يحفظه.",
};

/**
 * Choose what sits above the body. Switching kinds keeps what was entered for each kind, so trying
 * «صورة» and going back to «نص» loses nothing.
 */
export function HeaderEditor({
  header,
  headerUrl,
  onChange,
}: {
  header: TemplateHeader | undefined;
  headerUrl: string | null | undefined;
  onChange: (h: TemplateHeader | undefined, url?: string | null) => void;
}) {
  const kept = useRef<Partial<Record<HeaderFormat, { h: TemplateHeader; url?: string | null }>>>({});
  const format = header?.format ?? "NONE";
  const pick = (f: HeaderFormat | "NONE") => {
    if (header) kept.current[header.format] = { h: header, url: headerUrl };
    if (f === "NONE") return onChange(undefined, null);
    const back = kept.current[f];
    onChange(back?.h ?? { format: f }, back?.url ?? null);
  };
  return (
    <Panel className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="section-title">أعلى الرسالة</p>
        <span className="text-[13px] text-muted">اختياري</span>
      </div>
      <div role="radiogroup" aria-label="ما يظهر أعلى الرسالة" className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
        {(["NONE", "TEXT", "IMAGE", "VIDEO", "DOCUMENT", "LOCATION"] as const).map((f) => {
          const Icon = f === "NONE" ? X : HEADER_ICON[f];
          const on = format === f;
          return (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => pick(f)}
              className={cx(
                "flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-2 text-[14px] transition-colors",
                on ? "border-pine bg-pine-soft font-semibold text-pine-ink" : "border-line-strong bg-surface text-ink-2 hover:bg-sunk",
              )}
            >
              <Icon className="size-4 shrink-0" aria-hidden />
              {HEADER_LABEL[f]}
            </button>
          );
        })}
      </div>
      {header?.format === "TEXT" && <TextHeader header={header} onChange={(h) => onChange(h, null)} />}
      {(header?.format === "IMAGE" || header?.format === "VIDEO" || header?.format === "DOCUMENT") && (
        <MediaHeader header={header as TemplateHeader & { format: "IMAGE" | "VIDEO" | "DOCUMENT" }} url={headerUrl} onChange={onChange} />
      )}
      {header?.format === "LOCATION" && <LocationHeader header={header} onChange={(h) => onChange(h, null)} />}
      {format === "NONE" && <p className="text-[14px] text-muted">الرسالة تبدأ بنصها مباشرة.</p>}
    </Panel>
  );
}

function TextHeader({ header, onChange }: { header: TemplateHeader; onChange: (h: TemplateHeader) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const text = header.text ?? "";
  const hasName = text.includes(NAME_TOKEN);
  const insertName = () => {
    const el = input.current;
    const v = toEditor(text);
    const start = el?.selectionStart ?? v.length;
    const end = el?.selectionEnd ?? v.length;
    onChange({ ...header, text: fromEditor(v.slice(0, start) + EDIT_TOKEN + v.slice(end)) });
    requestAnimationFrame(() => {
      el?.focus();
      const pos = start + EDIT_TOKEN.length;
      el?.setSelectionRange(pos, pos);
    });
  };
  return (
    <Field label="نص أعلى الرسالة" hint="سطر واحد بخط عريض فوق النص.">
      {(id) => (
        <>
          <input
            id={id}
            ref={input}
            className="field font-semibold"
            placeholder="مثل: تفاصيل الطلب"
            value={toEditor(text)}
            onChange={(e) => onChange({ ...header, text: fromEditor(e.target.value.replace(/\n/g, " ")) })}
            autoComplete="off"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            {!hasName ? (
              <Button size="sm" variant="ghost" icon={<UserRound className="size-[18px] text-brass" />} onClick={insertName}>
                إدراج اسم المستلم
              </Button>
            ) : (
              <span className="text-[13px] text-muted">يصير «اسم المستلم» اسمَ كل مستلم.</span>
            )}
            <Counter value={text} max={HEADER_TEXT_MAX} />
          </div>
        </>
      )}
    </Field>
  );
}

function MediaHeader({
  header,
  url,
  onChange,
}: {
  header: TemplateHeader & { format: "IMAGE" | "VIDEO" | "DOCUMENT" };
  url: string | null | undefined;
  onChange: (h: TemplateHeader, url?: string | null) => void;
}) {
  const { uploadHeaderFile } = useTemplateActions();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rule = HEADER_MEDIA[header.format];
  const what = header.format === "IMAGE" ? "صورة" : header.format === "VIDEO" ? "فيديو" : "مستند PDF";
  const choose = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    if (!rule.mimes.includes(f.type)) {
      setError(header.format === "IMAGE" ? "اختر صورة JPG أو PNG." : header.format === "VIDEO" ? "اختر فيديو MP4." : "اختر ملف PDF.");
      return;
    }
    if (f.size > rule.maxBytes) {
      setError(`الملف أكبر من ${Math.round(rule.maxBytes / 1024 / 1024)} م.ب.`);
      return;
    }
    setBusy(true);
    try {
      const up = await uploadHeaderFile(f);
      onChange({ format: header.format, storageId: up.storageId, mime: f.type, size: f.size, filename: f.name }, up.url);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "تعذّر رفع الملف؛ حاول مرة أخرى.");
    } finally {
      setBusy(false);
    }
  };
  const has = !!header.storageId;
  return (
    <div>
      <input
        ref={file}
        type="file"
        accept={MEDIA_ACCEPT[header.format]}
        className="hidden"
        onChange={(e) => {
          void choose(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {has ? (
        <div className="flex items-center gap-3 rounded-xl border border-line p-2.5">
          {header.format === "IMAGE" && url ? (
            <img src={url} alt="" className="size-14 shrink-0 rounded-lg bg-sunk object-cover" />
          ) : (
            <span className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-sunk text-ink-2">
              {header.format === "VIDEO" ? <Video className="size-6" aria-hidden /> : header.format === "DOCUMENT" ? <FileText className="size-6" aria-hidden /> : <ImageIcon className="size-6" aria-hidden />}
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-medium" dir="auto">
              {header.filename || what}
            </span>
            <span className="block text-[13px] text-muted">{sizeText(header.size)}</span>
          </span>
          <Button size="sm" variant="secondary" busy={busy} onClick={() => file.current?.click()}>
            تغيير
          </Button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => file.current?.click()}
          disabled={busy}
          className="flex min-h-24 w-full flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-line-strong bg-sunk/50 px-3 py-4 text-[15px] font-medium text-pine hover:bg-pine-soft"
        >
          {busy ? <Spinner className="size-6" /> : <Plus className="size-6" aria-hidden />}
          {busy ? "جارٍ الرفع…" : `اختيار ${what}`}
        </button>
      )}
      {error ? <p className="mt-1 text-[13px] text-no">{error}</p> : <p className="hint">{MEDIA_HINT[header.format]} يُرسل نفس الملف مع كل رسالة.</p>}
    </div>
  );
}

function LocationHeader({ header, onChange }: { header: TemplateHeader; onChange: (h: TemplateHeader) => void }) {
  const l = header.location;
  const [coords, setCoords] = useState(l ? `${l.latitude}, ${l.longitude}` : "");
  const parsed = parseCoords(coords);
  const set = (patch: Partial<NonNullable<TemplateHeader["location"]>>) =>
    onChange({ ...header, location: { latitude: l?.latitude ?? NaN, longitude: l?.longitude ?? NaN, name: l?.name, address: l?.address, ...patch } });
  return (
    <div className="space-y-3">
      <Field
        label="الإحداثيات أو رابط خرائط Google"
        error={coords.trim() && !parsed ? "لم أجد إحداثيات هنا. في خرائط Google اضغط مطولًا على المكان وانسخ الرقمين." : null}
        hint={parsed ? `${parsed.latitude.toFixed(5)}، ${parsed.longitude.toFixed(5)}` : "مثل: 24.7136, 46.6753"}
      >
        {(id) => (
          <input
            id={id}
            className="field"
            dir="ltr"
            inputMode="text"
            placeholder="24.7136, 46.6753"
            value={coords}
            onChange={(e) => {
              setCoords(e.target.value);
              const p = parseCoords(e.target.value);
              set(p ?? { latitude: NaN, longitude: NaN });
            }}
            autoComplete="off"
          />
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="اسم المكان" hint="اختياري.">
          {(id) => <input id={id} className="field" placeholder="الفرع الرئيسي" value={l?.name ?? ""} onChange={(e) => set({ name: e.target.value })} />}
        </Field>
        <Field label="العنوان" hint="اختياري.">
          {(id) => <input id={id} className="field" placeholder="حي النخيل، الرياض" value={l?.address ?? ""} onChange={(e) => set({ address: e.target.value })} />}
        </Field>
      </div>
    </div>
  );
}

/* ---------------- Footer ---------------- */

export function FooterField({ value, onChange }: { value: string | undefined; onChange: (v: string | undefined) => void }) {
  return (
    <Panel className="p-4">
      <Field label="التذييل" hint={<span className="flex justify-between gap-2"><span>اختياري. سطر صغير رمادي أسفل النص، بلا متغيّرات.</span><Counter value={value ?? ""} max={FOOTER_MAX} /></span>}>
        {(id) => (
          <input
            id={id}
            className="field"
            placeholder="مثل: للاستفسار اتصل على 0500000000"
            value={value ?? ""}
            onChange={(e) => onChange(e.target.value.replace(/\n/g, " ") || undefined)}
            autoComplete="off"
          />
        )}
      </Field>
    </Panel>
  );
}

/* ---------------- Buttons ---------------- */

const LIMIT: Record<ButtonType, number> = { QUICK_REPLY: MAX_BUTTONS, URL: MAX_URL_BUTTONS, PHONE_NUMBER: 1, COPY_CODE: 1, FLOW: 1 };

/** Quick replies stay together at the top (WhatsApp's rule); the other kinds follow in the order added. */
export function ButtonsEditor({
  buttons,
  category,
  onChange,
  error,
}: {
  buttons: TemplateButton[];
  category: MetaCategory;
  onChange: (b: TemplateButton[]) => void;
  error?: string | null;
}) {
  const count = (k: ButtonType) => buttons.filter((b) => buttonKind(b) === k).length;
  const full = buttons.length >= MAX_BUTTONS;
  const add = (type: ButtonType) => {
    if (type === "QUICK_REPLY") {
      const at = buttons.filter((b) => buttonKind(b) === "QUICK_REPLY").length;
      onChange([...buttons.slice(0, at), { text: "", action: "none" }, ...buttons.slice(at)]);
    } else {
      onChange([...buttons, { text: "", action: "none", type }]);
    }
  };
  const put = (i: number, patch: Partial<TemplateButton>) => onChange(buttons.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <Panel className="space-y-3 p-4">
      <div className="flex items-center justify-between">
        <p className="section-title">الأزرار</p>
        <span className="num text-[13px] text-muted">{`اختياري، ${buttons.length} من ${MAX_BUTTONS}`}</span>
      </div>
      {buttons.length === 0 && <p className="text-[14px] text-muted">بلا أزرار. يمكن للمستلم الرد بالكتابة.</p>}
      {buttons.map((btn, i) => {
        const kind = buttonKind(btn);
        const Icon = BUTTON_TYPE_ICON[kind];
        return (
          <div key={i} className="border-t border-line pt-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink-2">
                <Icon className="size-4 text-wa-link" aria-hidden />
                {BUTTON_TYPE_LABEL[kind]}
              </span>
              <IconButton label="حذف الزر" className="-my-2 -me-2" onClick={() => onChange(buttons.filter((_, j) => j !== i))}>
                <X className="size-5" />
              </IconButton>
            </div>
            {kind === "COPY_CODE" ? (
              <Field label="الرمز الذي ينسخه المستلم" hint={`حروف إنجليزية وأرقام، حتى 20. نص الزر يكتبه واتساب «${COPY_CODE_LABEL}».`}>
                {(id) => (
                  <input
                    id={id}
                    className="field uppercase"
                    dir="ltr"
                    maxLength={20}
                    placeholder="VIP2026"
                    value={btn.code ?? ""}
                    onChange={(e) => put(i, { code: e.target.value.replace(/[^A-Za-z0-9]/g, "") })}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                  />
                )}
              </Field>
            ) : (
              <div className="space-y-2">
                {kind === "FLOW" && <p className="label">نص الزر</p>}
                <input
                  className="field"
                  aria-label={`نص الزر ${i + 1}`}
                  placeholder={kind === "URL" ? "مثل: موقع الفرع" : kind === "PHONE_NUMBER" ? "مثل: اتصل بنا" : "نص الزر"}
                  maxLength={25}
                  value={btn.text}
                  onChange={(e) => put(i, { text: e.target.value })}
                />
                {kind === "QUICK_REPLY" && (
                  <Field label="معرّف الرد" hint="اختياري، يصل هذا المعرّف إلى التطبيق عند الضغط على الزر.">
                    {(id) => <input id={id} className="field" dir="ltr" maxLength={128}
                      placeholder={`BUTTON_${i}`} value={btn.action === "none" ? "" : btn.action}
                      onChange={(e) => put(i, { action: e.target.value || "none" })} />}
                  </Field>
                )}
                {kind === "URL" && (
                  <input
                    className="field"
                    dir="ltr"
                    type="url"
                    inputMode="url"
                    aria-label="الرابط"
                    placeholder="https://"
                    value={btn.url ?? ""}
                    onChange={(e) => put(i, { url: e.target.value.trim() })}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                  />
                )}
                {kind === "URL" && (
                  <label className="flex min-h-11 items-center gap-2 text-sm text-ink-2">
                    <input type="checkbox" className="size-4 accent-pine" checked={btn.url?.endsWith(NAME_TOKEN) ?? false}
                      onChange={(e) => put(i, { url: e.target.checked ? (btn.url ?? "") + NAME_TOKEN : btn.url?.slice(0, -NAME_TOKEN.length) })} />
                    أضف رمز الرابط الخاص بكل مستلم إلى نهاية الرابط
                  </label>
                )}
                {kind === "FLOW" && (
                  <>
                    {btn.flowId
                      ? <p className="text-[15px] font-medium text-pine-ink" role="status">مرتبط بنموذج واتساب <bdi>{btn.flowId}</bdi></p>
                      : <>
                          <p className="text-[15px] font-medium text-warn" role="status">لم يُربط نموذج بهذا الزر بعد</p>
                          <FlowPublisher onUse={id => put(i, { flowId: id, flowScreen: undefined })} />
                        </>}
                    <details className="group space-y-3 text-[15px] leading-6 text-ink-2">
                      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between font-medium text-ink-2 [&::-webkit-details-marker]:hidden">ربط نموذج منشور وإعدادات متقدمة<ChevronDown aria-hidden className="size-5 group-open:rotate-180" /></summary>
                      <Field label="معرّف النموذج المنشور" hint="انسخه من قسم النماذج (Flows) في مدير واتساب.">
                        {(id) => <input id={id} className="field" dir="ltr" inputMode="numeric" placeholder="123456789012345" value={btn.flowId ?? ""} onChange={(e) => put(i, { flowId: e.target.value.trim() })} />}
                      </Field>
                      <Field label="معرّف شاشة البداية" hint="اتركه فارغًا لفتح أول شاشة.">
                        {(id) => <input id={id} className="field" dir="ltr" placeholder="START" value={btn.flowScreen ?? ""} onChange={(e) => put(i, { flowScreen: e.target.value.trim() })} />}
                      </Field>
                    </details>
                  </>
                )}
                {kind === "PHONE_NUMBER" && (
                  <input
                    className="field"
                    dir="ltr"
                    type="tel"
                    inputMode="tel"
                    aria-label="رقم الاتصال مع رمز الدولة"
                    placeholder="+966 5x xxx xxxx"
                    value={btn.phone ?? ""}
                    onChange={(e) => put(i, { phone: e.target.value })}
                    autoComplete="off"
                  />
                )}
              </div>
            )}
          </div>
        );
      })}
      {error && <p className="text-[13px] text-no">{error}</p>}
      {!full && (
        <div className="grid grid-cols-2 gap-2 border-t border-line pt-3" role="group" aria-label="إضافة زر">
          <p className="col-span-full flex items-center gap-1.5 text-[15px] font-semibold text-ink-2">
            <Plus aria-hidden className="size-4 text-pine" />{buttons.length ? "إضافة زر آخر" : "إضافة زر"}
          </p>
          {(["QUICK_REPLY", "URL", "PHONE_NUMBER", "COPY_CODE", "FLOW"] as const).map((k) => {
            const blocked = count(k) >= LIMIT[k] || (k === "COPY_CODE" && category !== "MARKETING");
            if (blocked) return null;
            const Icon = BUTTON_TYPE_ICON[k];
            return (
              <button key={k} type="button" className="flex min-h-11 items-center gap-2 rounded-xl bg-sunk px-3 text-start text-sm font-medium text-ink hover:bg-pine-soft" onClick={() => add(k)}>
                <Icon className="size-4 shrink-0 text-pine" aria-hidden />{BUTTON_TYPE_LABEL[k]}
              </button>
            );
          })}
        </div>
      )}
      <p className="hint">
        {category !== "MARKETING" && "زر نسخ الرمز للقوالب التسويقية فقط. "}
        إذا زادت الأزرار عن ثلاثة يعرض واتساب زرين ثم «عرض كل الخيارات».
      </p>
    </Panel>
  );
}

/* ---------------- Read-only ---------------- */

/** What a sent template has above its body, in words (the preview shows it). */
export function HeaderSummary({ header }: { header: TemplateHeader }): ReactNode {
  const Icon = HEADER_ICON[header.format];
  const l = header.location;
  return (
    <span className="flex items-start gap-2 text-[15px]">
      <Icon className="mt-1 size-4 shrink-0 text-wa-link" aria-hidden />
      <span className="min-w-0">
        <span className="font-medium">{HEADER_LABEL[header.format]}</span>
        {header.format === "TEXT" && header.text && (
          <span className="ms-1.5 text-ink-2">«{header.text.split(NAME_TOKEN).join("اسم المستلم")}»</span>
        )}
        {header.filename && (
          <span className="ms-1.5 text-ink-2" dir="auto">
            {header.filename}
          </span>
        )}
        {l && (
          <a
            className="ms-1.5 text-pine underline decoration-dotted underline-offset-4"
            href={`https://www.google.com/maps?q=${l.latitude},${l.longitude}`}
            target="_blank"
            rel="noreferrer"
          >
            {l.name || `${l.latitude}, ${l.longitude}`}
          </a>
        )}
      </span>
    </span>
  );
}

/** What a button does, in a few words, for the read-only view and the confirm sheet. */
export function buttonTarget(b: Pick<TemplateButton, "type" | "url" | "phone" | "code" | "flowId" | "flowScreen">): string | null {
  const k = buttonKind(b);
  if (k === "URL") return b.url ?? null;
  if (k === "PHONE_NUMBER") return b.phone ?? null;
  if (k === "COPY_CODE") return b.code ?? null;
  if (k === "FLOW") return [b.flowId, b.flowScreen].filter(Boolean).join(" · ");
  return null;
}

const blankCard = (): TemplateCard => ({ storageId: "", button: "", text: "", url: "" });
export function CardsEditor({ cards, urls, onChange }: {
  cards: TemplateCard[]; urls: (string | null)[]; onChange: (cards: TemplateCard[], urls: (string | null)[]) => void;
}) {
  const latest = useRef({ cards, urls });
  latest.current = { cards, urls };
  const update = (i: number, patch: Partial<TemplateCard>, url?: string | null) => {
    const { cards, urls } = latest.current;
    onChange(cards.map((c, n) => n === i ? { ...c, ...patch } : c), cards.map((_, n) => n === i && url !== undefined ? url : urls[n] ?? null));
  };
  return (
    <Panel className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="section-title">بطاقات الصور</p>
        {cards.length ? <Button variant="ghost" size="sm" onClick={() => onChange([], [])}>إزالة البطاقات</Button> : null}
      </div>
      {cards.map((c, i) => (
        <div key={i} className="space-y-2 rounded-xl border border-line p-3">
          <div className="flex items-center justify-between">
            <p className="label">بطاقة {i + 1}</p>
            {cards.length > 2 && <IconButton label="حذف البطاقة" onClick={() => onChange(cards.filter((_, n) => n !== i), urls.filter((_, n) => n !== i))}><X className="size-4" /></IconButton>}
          </div>
          <MediaHeader header={{ format: "IMAGE", storageId: c.storageId }} url={urls[i]} onChange={(h, url) => update(i, { storageId: h.storageId }, url)} />
          <input className="field" aria-label="نص البطاقة" placeholder="نص البطاقة" maxLength={160} value={c.text} onChange={(e) => update(i, { text: e.target.value })} />
          <input className="field" aria-label="نص زر البطاقة" placeholder="نص الزر" maxLength={25} value={c.button} onChange={(e) => update(i, { button: e.target.value })} />
          <input className="field" dir="ltr" type="url" aria-label="رابط البطاقة" placeholder="https://" value={c.url} onChange={(e) => update(i, { url: e.target.value.trim() })} />
        </div>
      ))}
      {cards.length < 10 && (
        <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() =>
          cards.length ? onChange([...cards, blankCard()], [...urls, null]) : onChange([blankCard(), blankCard()], [null, null])}>
          {cards.length ? "إضافة بطاقة" : "إضافة بطاقات متتابعة"}
        </Button>
      )}
      <p className="hint">من بطاقتين إلى عشر بطاقات، لكل منها صورة ونص وزر رابط. يمرّر المستلم بينها أفقيًا.</p>
    </Panel>
  );
}

function FlowPublisher({ onUse }: { onUse(id: string): void }) {
  const { publishFlow } = useTemplateActions();
  const { run, busy } = useRun();
  const [confirm, setConfirm] = useState(false);
  const [name, setName] = useState("");
  const [json, setJson] = useState("");
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer rounded-xl bg-pine-soft px-3 py-3 text-[15px] font-semibold text-pine-ink">نشر نموذج جديد</summary>
      <Field label="اسم النموذج">
        {(id) => <input id={id} className="field" maxLength={255} dir="auto" value={name} onChange={e => setName(e.target.value)} />}
      </Field>
      <Field label="تعريف النموذج بصيغة JSON">
        {(id) => <textarea id={id} className="field font-mono" rows={6} dir="ltr" value={json} spellCheck={false} onChange={e => setJson(e.target.value)} />}
      </Field>
      <Button disabled={!name.trim() || !json.trim()} busy={busy === "publish"}
        onClick={() => setConfirm(true)}>نشر النموذج واستخدامه</Button>
      <ConfirmSheet open={confirm} onClose={() => setConfirm(false)} title="نشر النموذج في واتساب؟"
        text={`سيُنشر نموذج «${name}» في حساب واتساب. لا يمكن تغيير محتواه بعد النشر. إذا كان هناك نموذج منشور بهذا الاسم فسنستخدمه كما هو.`}
        confirmLabel="تأكيد النشر" onConfirm={async () => {
          onUse(await run("publish", () => publishFlow(name, json)));
          setName("");
          setJson("");
        }} />
    </details>
  );
}
