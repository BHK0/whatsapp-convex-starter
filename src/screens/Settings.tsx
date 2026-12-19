import { useState, type ReactNode } from "react";
import { AlertTriangle, FlaskConical, Info, MessagesSquare, OctagonAlert, Pencil, ShieldCheck } from "lucide-react";
import { useQuery, useMutation } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { Badge, Button, ConfirmSheet, Field, Panel, Spinner, Switch } from "../components/ui";
import { useRun, useToast } from "../components/toast";
import { cx, formatAgo, toIntlPhone } from "../lib/format";
import { campaignsText, messagesText } from "../lib/arabic";
import type { Tone } from "../lib/labels";

const SECTIONS = {
  test: { label: "وضع التجربة", icon: FlaskConical },
  account: { label: "حساب واتساب", icon: MessagesSquare },
} as const;

function Section({ id, sub, children, aside }: { id: keyof typeof SECTIONS; sub?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  const { label, icon: Icon } = SECTIONS[id];
  return (
    <section id={id} className="scroll-mt-24" aria-labelledby={`${id}-title`}>
      <div className="mb-3 flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-pine-soft text-pine" aria-hidden>
          <Icon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={`${id}-title`} className="text-lg leading-7 font-semibold">{label}</h2>
          {sub && <p className="text-sm leading-5 text-muted">{sub}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function TestModePanel() {
  const s = useQuery(api.settings.get, {});
  const isAdmin = s?.role === "admin";
  const setTestMode = useMutation(api.settings.setTestMode);
  const { run, busy } = useRun();
  const toast = useToast();
  const [askOff, setAskOff] = useState(false);
  const [askOn, setAskOn] = useState(false);
  const settling = s?.testMode ? (s.testModeSettling ?? 0) : 0;

  return (
    <Section id="test">
      <Panel className={cx("p-4", s?.testMode && "border-brass/50")}>
        {s === undefined ? (
          <Spinner />
        ) : (
          <div className="flex items-start gap-3">
            <span className={cx("flex size-10 shrink-0 items-center justify-center rounded-xl", s.testMode ? "bg-brass-soft text-brass" : "bg-ok-soft text-ok")}>
              {s.testMode ? <FlaskConical className="size-5" /> : <ShieldCheck className="size-5" />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[16px] font-semibold">
                {!s.testMode ? "متوقف" : settling ? "جارٍ التفعيل" : "مفعّل"}
              </p>
              <p className="mt-0.5 text-[14px] leading-6 text-ink-2">
                {s.testMode ? (
                  <>
                    لا تُرسل أي رسالة إلا إلى أرقام التجربة، وأي رسالة لغيرها تُحجب وتظهر «محجوبة». تصل رسائل التجربة فعلًا إلى هذه الأرقام.
                  </>
                ) : (
                  "يمكن إرسال الرسائل إلى أرقام المستلمين الفعليين."
                )}
              </p>
            </div>
            {isAdmin && (
              <Switch
                label="وضع التجربة"
                checked={s.testMode}
                disabled={!!busy || (s.testMode && !s.testRecipientMasked) || !s.testModeOffPhrase}
                onChange={(v) => (v ? setAskOn(true) : setAskOff(true))}
              />
            )}
          </div>
        )}
        {settling > 0 && (
          <p role="status" className="mt-3 flex items-start gap-2 rounded-lg bg-warn-soft px-3 py-2.5 text-[14px] leading-6 text-warn">
            <Spinner className="mt-1 size-4 shrink-0 text-warn" />
            <span>
              جارٍ التفعيل: {messagesText(settling)} أُذن بإرسالها قبل التفعيل، وقد تكون في الطريق ولا يمكن إيقافها. يكتمل خلال دقائق.
            </span>
          </p>
        )}
        {s && !s.testRecipientMasked && (
          <p className="mt-3 text-warn">الإرسال محجوب. لم يُضبط رقم التجربة الأساسي في الخادم.</p>
        )}
        {s && isAdmin && s.testRecipients.length > 0 && (
          <TestNumbers phones={s.testRecipients.map(r => r.phone)} max={s.maxTestRecipients} />
        )}
      </Panel>
      <ConfirmSheet
        open={askOff}
        onClose={() => setAskOff(false)}
        title="إيقاف وضع التجربة؟"
        danger
        phrase={s?.testModeOffPhrase}
        confirmLabel="إيقاف وضع التجربة"
        text={
          <div className="space-y-2">
            <p className="flex items-start gap-2 rounded-xl bg-no-soft px-3 py-2.5 font-medium text-no">
              <OctagonAlert className="mt-1 size-5 shrink-0" aria-hidden />
              بعد الإيقاف تصل الرسائل إلى المستلمين الفعليين، ولا يمكن استرجاع ما أُرسل.
            </p>
            <p>تأكد من اعتماد القوالب وصحة أرقام المستلمين ونجاح الإرسال التجريبي. يُسجَّل هذا التغيير باسمك في سجل العمليات.</p>
          </div>
        }
        onConfirm={(typed) => run("off", () => setTestMode({ on: false, confirmPhrase: typed }), "أُوقف وضع التجربة")}
      />
      <ConfirmSheet
        open={askOn}
        onClose={() => setAskOn(false)}
        title="تفعيل وضع التجربة؟"
        confirmLabel="تفعيل وضع التجربة"
        text={
          <div className="space-y-2">
            <p>تتوقف كل الحملات الجارية فورًا، ولا يُرسل بعدها شيء إلا إلى أرقام التجربة.</p>
            <p className="rounded-xl bg-warn-soft px-3 py-2.5 text-warn">
              الرسائل التي أُذن بإرسالها قبل لحظة التفعيل قد تكون في الطريق، ولا يمكن إيقافها ولا استرجاعها.
            </p>
          </div>
        }
        onConfirm={async () => {
          const r = await run("on", () => setTestMode({ on: true }));
          if (!r.testMode) return;
          const bits = [
            r.pausedCampaigns ? `أُوقفت ${campaignsText(r.pausedCampaigns)}` : "",
            r.cancelledMessages ? `أُلغيت ${messagesText(r.cancelledMessages)}` : "",
          ].filter(Boolean);
          const inFlight = r.inFlight
            ? ` ${messagesText(r.inFlight)} أُذن بإرسالها قبل التفعيل وقد تكون في الطريق.`
            : "";
          toast.ok(`فُعّل وضع التجربة${bits.length ? `. ${bits.join("، ")}.` : "."}${inFlight}`);
        }}
      />
    </Section>
  );
}

function TestNumbers({ phones, max }: { phones: string[]; max: number }) {
  const save = useMutation(api.settings.setTestRecipients);
  const { run } = useRun();
  const [before, setBefore] = useState<string[] | null>(null);
  const [draft, setDraft] = useState("");
  const entries = draft.split(/\r?\n/).map(n => n.trim()).filter(Boolean).map(toIntlPhone);
  const invalid = entries.includes(null) || entries.length >= max || new Set([phones[0], ...entries]).size !== entries.length + 1;
  return (
    <div className="mt-4 border-t border-line pt-3">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">أرقام التجربة ({phones.length}/{max})</p>
        <Button variant="secondary" size="sm" icon={<Pencil className="size-4" />} onClick={() => {
          setBefore(phones);
          setDraft(phones.slice(1).map(n => "+" + n).join("\n"));
        }}>تعديل الأرقام الإضافية</Button>
      </div>
      <ul className="mt-2 divide-y divide-line">
        {phones.map((phone, i) => (
          <li key={phone} className="flex min-h-11 items-center justify-between gap-3">
            <bdi className="tabular-nums" dir="ltr">+{phone}</bdi>
            {i === 0 && <Badge tone="brass">الرقم الدائم</Badge>}
          </li>
        ))}
      </ul>
      <ConfirmSheet open={!!before} onClose={() => setBefore(null)} title="تعديل أرقام التجربة"
        text="أدخل الأرقام الإضافية فقط. تأكد من موافقة أصحابها على استقبال رسائل التجربة. لحذف رقم، أزل سطره."
        confirmLabel="حفظ الأرقام" disabled={invalid || !before}
        onConfirm={async () => {
          if (!before || invalid) return;
          await run("save", () => save({ previous: before, phones: entries.filter(n => n !== null) }), "حُفظت أرقام التجربة");
        }}>
        <Field label="الأرقام الإضافية" hint={"رقم دولي في كل سطر، بحد أقصى " + (max - 1)}
          error={invalid ? "تحقّق من عدد الأرقام ورموز الدول وتأكد من عدم تكرار أي رقم." : null}>
          {id => <textarea id={id} className="field text-left" dir="ltr" rows={max - 1} placeholder="+1 202 555 0123"
            value={draft} onChange={e => setDraft(e.target.value)} />}
        </Field>
      </ConfirmSheet>
    </div>
  );
}

const SEVERITY: Record<Doc<"accountEvents">["severity"], { icon: typeof Info; tone: string }> = {
  info: { icon: Info, tone: "bg-info-soft text-info" },
  warning: { icon: AlertTriangle, tone: "bg-warn-soft text-warn" },
  critical: { icon: OctagonAlert, tone: "bg-no-soft text-no" },
};

const NAME_STATUS: Record<string, { label: string; tone: Tone }> = {
  APPROVED: { label: "معتمد", tone: "ok" },
  AVAILABLE_WITHOUT_REVIEW: { label: "متاح", tone: "ok" },
  PENDING_REVIEW: { label: "قيد المراجعة", tone: "info" },
  DECLINED: { label: "مرفوض", tone: "no" },
  EXPIRED: { label: "منتهٍ", tone: "no" },
  NONE: { label: "لا يوجد", tone: "wait" },
};
const PHONE_QUALITY: Record<string, { label: string; tone: Tone }> = {
  GREEN: { label: "عالية", tone: "ok" },
  YELLOW: { label: "متوسطة", tone: "warn" },
  RED: { label: "منخفضة", tone: "no" },
  UNKNOWN: { label: "غير معروفة", tone: "wait" },
};

function PhoneStatus() {
  const s = useQuery(api.settings.get, {});
  if (!s) return null;
  const p = s.phone;
  if (!p)
    return <p className="border-b border-line px-4 py-3 text-[14px] text-muted">لم تُقرأ حالة الرقم من واتساب بعد. تُحدَّث كل 30 دقيقة.</p>;
  const name = p.nameStatus ? (NAME_STATUS[p.nameStatus] ?? { label: p.nameStatus, tone: "wait" as Tone }) : null;
  const q = p.qualityRating ? (PHONE_QUALITY[p.qualityRating] ?? { label: p.qualityRating, tone: "wait" as Tone }) : null;
  return (
    <dl className="divide-y divide-line border-b border-line text-[14px]">
      <Row label="اسم العرض">
        <span className="flex flex-wrap items-center justify-end gap-2">
          <span className="font-medium">{p.verifiedName ?? "غير معروف"}</span>
          {name && <Badge tone={name.tone}>{name.label}</Badge>}
        </span>
      </Row>
      <Row label="جودة الرقم">{q ? <Badge tone={q.tone} dot>{q.label}</Badge> : "غير معروفة"}</Row>
      {p.error && (
        <Row label="آخر قراءة">
          <span className="text-no" dir="auto">
            {p.error}
          </span>
        </Row>
      )}
      {p.checkedAt && <p className="px-4 py-2 text-[12px] text-muted">آخر فحص {formatAgo(p.checkedAt)}</p>}
    </dl>
  );
}

export function WhatsAppAccountPanel() {
  const settings = useQuery(api.settings.get, {});
  const events = useQuery(api.settings.accountEvents, settings?.role === "admin" ? { limit: 50 } : "skip");
  if (!settings) return <Spinner />;
  if (settings.role !== "admin") return null;
  return (
    <Section id="account" sub="اسم العرض وجودة الرقم وآخر التحديثات من واتساب.">
      <Panel>
        <PhoneStatus />
        {events === undefined ? (
          <div className="p-4">
            <Spinner />
          </div>
        ) : events.length === 0 ? (
          <p className="px-4 py-5 text-[14px] text-muted">لا توجد تحديثات من واتساب.</p>
        ) : (
          <ul className="divide-y divide-line">
            {events.map((e) => {
              const S = SEVERITY[e.severity] ?? SEVERITY.info;
              const Icon = S.icon;
              return (
                <li key={e._id} className="flex items-start gap-3 px-4 py-3">
                  <span className={cx("flex size-9 shrink-0 items-center justify-center rounded-lg", S.tone)}>
                    <Icon className="size-[18px]" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-medium">{e.summary}</p>
                    <p className="text-[12px] text-muted">{formatAgo(e.at)}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </Section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-4 py-3">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </div>
  );
}
