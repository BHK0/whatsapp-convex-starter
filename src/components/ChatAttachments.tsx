import { useState, type FormEvent } from "react";
import { ChevronRight, ContactRound, FilePlus2, Form, Link2, List, LocateFixed, MapPin, MapPinPlus, PhoneIncoming, RectangleEllipsis, SendHorizontal, Sticker } from "lucide-react";
import { chatError, type ChatContent } from "../../convex/lib/chat";
import { toIntlPhone } from "../lib/format";
import { Button, Field, Sheet } from "./ui";
import { useToast } from "./toast";

const options = [
  ["file", "صورة أو ملف", FilePlus2],
  ["location", "موقع", MapPin],
  ["contact", "جهة اتصال", ContactRound],
  ["sticker", "ملصق", Sticker],
  ["buttons", "أزرار ردّ", RectangleEllipsis],
  ["list", "قائمة خيارات", List],
  ["url", "زرّ رابط", Link2],
  ["flow", "نموذج واتساب", Form],
  ["requestLocation", "طلب الموقع", MapPinPlus],
  ["requestPhone", "طلب الرقم", PhoneIncoming],
] as const;

type Kind = ChatContent["kind"];
const groups = [
  { heading: "إرفاق", items: options.slice(0, 4) },
  { heading: "رسائل تفاعلية", items: options.slice(4) },
];
const digits = (s: string) => s.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/٫/g, ".");

export function ChatAttachments({ name, onClose, onFile, onSend }: {
  name: string;
  onClose(): void;
  onFile(sticker: boolean): void;
  onSend(chat: ChatContent): Promise<void>;
}) {
  const [kind, setKind] = useState<Kind>();
  const [sending, setSending] = useState(false);
  const [locating, setLocating] = useState(false);
  const [coordinates, setCoordinates] = useState(["", ""]);
  const toast = useToast();

  function locate() {
    setLocating(true);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      setCoordinates([coords.latitude.toFixed(6), coords.longitude.toFixed(6)]);
      setLocating(false);
    }, () => {
      setLocating(false);
      toast.error(new Error("تعذّر تحديد موقعك. أدخل الإحداثيات يدويًا أو اسمح بالوصول إلى الموقع."));
    }, { timeout: 12000, enableHighAccuracy: true });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!kind || sending) return;
    const fields = new FormData(event.currentTarget);
    const get = (k: string) => String(fields.get(k) ?? "").trim();
    const text = get("text"), label = get("label");
    const choices = get("choices").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    let chat: ChatContent;
    switch (kind) {
      case "location": {
        const [latitude, longitude] = coordinates.map((s) => s.trim() ? Number(digits(s)) : NaN);
        chat = { kind, latitude, longitude, name: get("name") || undefined, address: get("address") || undefined };
        break;
      }
      case "contact": {
        const raw = digits(get("phone")).replace(/[-()\s]/g, "").replace(/^00/, "+");
        const phone = /^\d+$/.test(raw) ? "+" + (toIntlPhone(raw) ?? raw) : raw;
        chat = { kind, phone, name: get("name") };
        break;
      }
      case "buttons": chat = { kind, text, choices }; break;
      case "list": chat = { kind, text, choices, label }; break;
      case "url": chat = { kind, text, url: get("url"), label }; break;
      case "flow": chat = { kind, text, label, screen: get("screen") || undefined, flowId: digits(get("flowId")) }; break;
      default: chat = { kind, text };
    }
    const issue = chatError(chat);
    if (issue) return toast.error(new Error(issue));
    setSending(true);
    try {
      await onSend(chat);
      onClose();
    } catch (error) {
      toast.error(error);
    } finally {
      setSending(false);
    }
  }

  const title = options.find(([key]) => key === kind)?.[1] ?? "إرسال إلى " + name;
  return (
    <Sheet
      open
      title={title}
      subtitle={kind ? name : undefined}
      scrollKey={options.findIndex(([key]) => key === kind)}
      onClose={() => !sending && onClose()}
      footer={kind && (
        <div className="flex items-center gap-3">
          <Button variant="secondary" disabled={sending} onClick={() => setKind(undefined)} icon={<ChevronRight className="size-4" />}>رجوع</Button>
          <Button type="submit" form="chat-card" className="flex-1" busy={sending} disabled={kind === "location" && locating}
            icon={<SendHorizontal className="size-5 -scale-x-100" />}>إرسال</Button>
        </div>
      )}
    >
      {!kind ? (
        <div className="space-y-5">
          {groups.map(({ heading, items }) => (
            <section key={heading}>
              <h3 className="mb-2 text-[15px] font-semibold text-ink-2">{heading}</h3>
              <div className="grid grid-cols-2 gap-2">
                {items.map(([key, label, Icon]) => (
                  <button
                    type="button"
                    key={key}
                    onClick={() => {
                      if (key === "file" || key === "sticker") {
                        onFile(key === "sticker");
                        onClose();
                      } else setKind(key);
                    }}
                    className="flex min-h-14 items-center gap-2.5 rounded-xl bg-sunk px-3 py-2.5 text-start text-[15px] font-semibold text-ink hover:bg-pine-soft sm:text-base"
                  >
                    <Icon className="size-[22px] shrink-0 text-pine" aria-hidden />{label}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <form id="chat-card" onSubmit={submit} className="space-y-3">
          {kind === "location" || kind === "contact" ? (
            <Field label={kind === "contact" ? "الاسم" : "اسم المكان"}>
              {(id) => <input id={id} name="name" className="field" required={kind === "contact"} maxLength={100} />}
            </Field>
          ) : (
            <Field label="الرسالة">
              {(id) => (
                <textarea id={id} name="text" className="field" rows={3} maxLength={kind === "list" ? 4096 : 1024} required
                  defaultValue={kind === "requestLocation" ? "فضلاً شارك موقعك معنا." : kind === "requestPhone" ? "فضلاً شارك رقم هاتفك معنا." : ""} />
              )}
            </Field>
          )}
          {kind === "contact" && (
            <Field label="رقم الهاتف">
              {(id) => <input id={id} name="phone" dir="ltr" type="tel" className="field" placeholder="+1 202 555 0123" required maxLength={32} />}
            </Field>
          )}
          {kind === "location" && (
            <>
              <Field label="العنوان (اختياري)">
                {(id) => <input id={id} name="address" className="field" maxLength={300} />}
              </Field>
              <div className="grid grid-cols-2 gap-3">
                {["خط العرض", "خط الطول"].map((label, i) => (
                  <Field key={i} label={label}>
                    {(id) => <input id={id} dir="ltr" className="field" inputMode="decimal" required placeholder={i ? "46.6753" : "24.7136"}
                      value={coordinates[i]} onChange={(e) => setCoordinates(coordinates.map((v, j) => i === j ? e.target.value : v))} />}
                  </Field>
                ))}
              </div>
              {typeof navigator !== "undefined" && !!navigator.geolocation && <Button variant="secondary" icon={<LocateFixed className="size-5" />} busy={locating} onClick={locate}>استخدام موقعي الحالي</Button>}
            </>
          )}
          {(kind === "buttons" || kind === "list") && (
            <Field label="الخيارات" hint={kind === "buttons" ? "كل خيار في سطر. حتى 3 أزرار و20 حرفًا لكل زر." : "كل خيار في سطر. حتى 10 خيارات و24 حرفًا لكل خيار."}>
              {(id) => <textarea id={id} name="choices" className="field" rows={kind === "buttons" ? 3 : 5} placeholder={"الخيار الأول\nالخيار الثاني"} required />}
            </Field>
          )}
          {kind === "url" && (
            <Field label="الرابط">
              {(id) => <input id={id} name="url" dir="ltr" className="field" type="url" placeholder="https://" maxLength={2048} required />}
            </Field>
          )}
          {kind === "flow" && (
            <>
              <Field label="معرّف النموذج" hint={"استخدم معرّف نموذج منشور في مدير واتساب."}>
                {(id) => <input id={id} name="flowId" dir="ltr" className="field" inputMode="numeric" maxLength={32} required />}
              </Field>
              <Field label="معرّف شاشة البداية (اختياري)">
                {(id) => <input id={id} name="screen" dir="ltr" className="field" placeholder="FIRST_ENTRY_SCREEN" maxLength={80} />}
              </Field>
            </>
          )}
          {(kind === "list" || kind === "url" || kind === "flow") && (
            <Field label="نص الزر">
              {(id) => <input id={id} name="label" maxLength={kind === "flow" ? 30 : 20} className="field" required
                defaultValue={kind === "list" ? "عرض الخيارات" : kind === "flow" ? "فتح النموذج" : "فتح الرابط"} />}
            </Field>
          )}
        </form>
      )}
    </Sheet>
  );
}
