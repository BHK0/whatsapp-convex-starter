import { useEffect, useRef, useState } from "react";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id, Doc } from "../../convex/_generated/dataModel";
import { Check, ChevronDown, ChevronLeft, FileText, FlaskConical, Info, Send as SendIcon, Users } from "lucide-react";
import { useTemplates } from "./TemplateData";
import { Badge, Button, ConfirmSheet, EmptyState, Field, ListSkeleton, PageHeader, Panel, Sheet, Spinner } from "../components/ui";
import { useRun, useToast } from "../components/toast";
import { BodyWithName, ChatBackdrop, TemplateBubble, WaBubble } from "../components/WaBubble";
import { cx, formatStamp, toLocalPhone } from "../lib/format";
import { contactsText, messagesText } from "../lib/arabic";
import { errorText } from "../lib/errors";
import { AUDIENCE_LABEL, CAMPAIGN_STATUS_LABEL, CAMPAIGN_STATUS_TONE, templateBlocked, templateBlockedReason, templateTitle } from "../lib/labels";
import { audienceText, campaignTitle, campaignState, CampaignCheck, CampaignHealth, parseTimes, TimingPicker, TimingSummary, type TimeInputs } from "./CampaignOptions";
import type { AudienceKind, Campaign, CampaignPreview, Template } from "../lib/types";
import type { Audience } from "../../convex/lib/audience";

export type SendScreenProps = {
  isAdmin: boolean;
  onOpenCampaign: (id: string) => void;
  onOpenTemplate?: (id?: string) => void;
  /** Host applications can pass a custom segment here. The user still reviews it. */
  initialContactIds?: Id<"contacts">[];
};

function useCampaigns(): Campaign[] | undefined {
  const templates = useTemplates();
  const rows = useQuery(api.campaigns.list, {});
  const counts = useQuery(api.campaigns.counts, {});
  if (!rows || !counts) return;
  const live = new Map(counts.map(c => [c.campaignId, c.counts]));
  const titles = new Map(templates?.map(t => [t._id, t.title]));
  return rows.map(c => ({ ...c, counts: live.get(c._id) ?? c.counts, templateTitle: titles.get(c.templateId) }));
}

export function SendScreen({ isAdmin, onOpenCampaign, onOpenTemplate, initialContactIds }: SendScreenProps) {
  const [testOpen, setTestOpen] = useState(false);
  return (
    <>
      <PageHeader
        title="الإرسال"
        sub="قالب معتمد إلى مجموعة من المستلمين"
        actions={
          isAdmin && (
            <Button variant="secondary" size="sm" icon={<FlaskConical className="size-[18px] text-brass" />} onClick={() => setTestOpen(true)}>
              إرسال تجريبي
            </Button>
          )
        }
      />
      {isAdmin ? (
        <Wizard onOpenCampaign={onOpenCampaign} onOpenTemplate={onOpenTemplate} initialContactIds={initialContactIds} />
      ) : (
        <p className="flex items-start gap-2 rounded-xl bg-sunk px-4 py-3 text-[14px] leading-6 text-ink-2">
          <Info className="mt-1 size-4 shrink-0" aria-hidden />
          الإرسال إلى مجموعة للمشرف فقط. يمكنك متابعة الحملات أدناه، والرد على المستلمين من المحادثات.
        </p>
      )}
      <PastCampaigns onOpenCampaign={onOpenCampaign} />
      {isAdmin && <TestSendSheet open={testOpen} onClose={() => setTestOpen(false)} />}
    </>
  );
}

/* ---------------- Wizard ---------------- */

const STEPS = ["القالب", "المستلمون", "المراجعة"];

function Steps({ step, onJump }: { step: number; onJump: (i: number) => void }) {
  return (
    <ol className="mb-4 grid grid-cols-3 gap-1 rounded-xl bg-sunk p-1" aria-label="خطوات الإرسال">
      {STEPS.map((s, i) => (
        <li key={s} className="min-w-0">
          <button
            type="button"
            disabled={i > step}
            onClick={() => onJump(i)}
            aria-current={i === step ? "step" : undefined}
            className={cx(
              "flex min-h-11 w-full flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-lg px-1 py-1 text-center disabled:cursor-default sm:px-2",
              i === step ? "bg-surface shadow-sm" : i < step && "hover:bg-surface/70",
            )}
          >
            <span
              className={cx(
                "num flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                i < step ? "bg-pine-soft text-pine-ink" : i === step ? "bg-pine text-on-pine" : "bg-surface text-muted",
              )}
            >
              {i < step ? <Check className="size-4" /> : i + 1}
            </span>
            <span className={cx("text-xs whitespace-nowrap", i === step ? "font-semibold text-ink" : "text-muted")}>{s}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/** Select one contact at a time so navigating hundreds of personalised cards takes one tap. */
function ContactPreview({ preview, template }: { preview: CampaignPreview; template?: Template }) {
  const [index, setIndex] = useState(0);
  const samples = preview.samples;
  const shown = samples[index] ?? samples[0];
  return (
    <div className="space-y-2">
      <Field label="الرسالة كما ستصل للمستلم">
        {id => (
          <select id={id} className="field" value={index} onChange={event => setIndex(Number(event.target.value))}>
            {samples.map((s, i) => <option key={s.phone} value={i}>{s.name} · {toLocalPhone(s.phone)}</option>)}
          </select>
        )}
      </Field>
      <ChatBackdrop>
        <div className="min-w-0" aria-live="polite">
          {template ? <TemplateBubble t={template} body={shown.body} header={shown.headerText} /> :
            <WaBubble body={shown.body} buttons={preview.buttons} />}
          {shown.urls?.map((url, j) => <bdi key={j} className="mt-2 block rounded-lg bg-surface px-3 py-2 text-sm text-ink-2 [overflow-wrap:anywhere]" dir="ltr">{url}</bdi>)}
        </div>
      </ChatBackdrop>
    </div>
  );
}

function Wizard({ onOpenCampaign, onOpenTemplate, initialContactIds }: Omit<SendScreenProps, "isAdmin">) {
  const templates = useTemplates();
  const settings = useQuery(api.settings.get, {});
  const client = useConvex();
  const start = useMutation(api.campaigns.start);
  const preflight = useAction(api.whatsapp.graph.preflight);
  const { run } = useRun();
  const toast = useToast();
  const [step, setStep] = useState(0);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [picked, setAudience] = useState<Audience>({ kind: "selected" });
  const [selected, setSelected] = useState<Id<"contacts">[]>(() => [...new Set(initialContactIds)]);
  const testMode = settings?.testMode;
  const audience: Audience = testMode ? { kind: "test" }
    : picked.kind === "selected" ? { kind: "selected", contactIds: selected } : picked;
  const needsContacts = audience.kind === "selected" && !selected.length;
  const contacts = useQuery(api.contacts.list, step === 1 && testMode === false ? {} : "skip")?.filter(c => !c.isTest);
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [checked, setChecked] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [times, setTimes] = useState<TimeInputs>({ start: null, end: null });
  const { timing, error: timingError } = parseTimes(times);
  const [staleNote, setStaleNote] = useState(false);
  const stepTop = useRef<HTMLDivElement>(null);
  const previousStep = useRef(step);
  const reviewTop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    stepTop.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    stepTop.current?.focus({ preventScroll: true });
  }, [step]);
  // when the preview is refreshed after a refused send, bring the refreshed review into view
  useEffect(() => {
    if (staleNote && preview) {
      reviewTop.current?.scrollIntoView({ block: "start", behavior: "smooth" });
      reviewTop.current?.focus({ preventScroll: true });
    }
  }, [staleNote, preview]);

  const testNumbers = settings?.testRecipients ?? [];
  // real campaigns that have failed sends, newest first: the choices of the "failed" group
  const campaigns = useCampaigns();
  const withFailed = (campaigns ?? []).filter((x) => !x.testMode && x.counts.failed > 0);
  const failedTotal = withFailed.reduce((n, x) => n + x.counts.failed, 0);

  const approved = templates?.filter((t) => t.status === "APPROVED");
  const available = approved?.filter((t) => !templateBlocked(t));
  const unavailable = approved?.flatMap((t) => {
    const blocker = templateBlocked(t);
    return blocker ? [{ template: t, blocker }] : [];
  });
  const tpl = approved?.find((t) => t._id === templateId);
  const selectedAvailable = !!tpl && !templateBlocked(tpl);

  const loadPreview = async (keepNote = false) => {
    if (!templateId) return;
    setPreview(null);
    setChecked(false);
    if (!keepNote) setStaleNote(false);
    setStep(2);
    try {
      setPreview(await run("preview", async () => {
        await preflight({});
        return client.query(api.campaigns.preview, { templateId: templateId as Id<"templates">, audience, ...timing });
      }));
    } catch {
      setStep(1);
    }
  };

  return (
    <Panel className="p-3 sm:p-4 lg:p-5">
      <div ref={stepTop} tabIndex={-1} className="scroll-mt-24 outline-none">
        <Steps step={step} onJump={setStep} />
      </div>

      {step === 0 &&
        (approved === undefined ? (
          <ListSkeleton rows={2} />
        ) : approved.length === 0 ? (
          <EmptyState
            icon={<FileText className="size-6" />}
            title="لا يوجد قالب معتمد"
            text="تحتاج قالبًا اعتمدته واتساب قبل الإرسال."
            action={onOpenTemplate &&
              <button type="button" onClick={() => onOpenTemplate()} className="font-medium text-pine">
                الذهاب إلى القوالب
              </button>
            }
          />
        ) : (
          <div className="space-y-4">
            {available?.length ? (
              <>
                <div role="radiogroup" aria-label="القالب" className="space-y-2">
                  {available.map((t) => (
                    <TemplateOption key={t._id} t={t} selected={t._id === templateId} onSelect={() => setTemplateId(t._id)} />
                  ))}
                </div>
                <div className="flex justify-end">
                  <Button className="w-full sm:w-auto" disabled={!selectedAvailable} onClick={() => setStep(1)}>
                    التالي
                  </Button>
                </div>
              </>
            ) : (
              <p className="rounded-xl bg-warn-soft px-4 py-3 text-sm text-warn">
                لا يوجد قالب جاهز للإرسال الآن. راجع أسباب عدم الإتاحة أدناه.
              </p>
            )}
            {!!unavailable?.length && (
              <details className="group rounded-xl border border-line bg-paper" open={available?.length ? undefined : true}>
                <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-4 text-sm font-medium [&::-webkit-details-marker]:hidden">
                  <span className="flex-1">القوالب غير المتاحة</span>
                  <span className="num text-muted">{unavailable.length}</span>
                  <ChevronDown className="size-4 shrink-0 text-muted group-open:rotate-180" aria-hidden />
                </summary>
                <ul className="divide-y divide-line border-t border-line px-4">
                  {unavailable.map(({ template, blocker }) => (
                    <li key={template._id} className="py-3">
                      <button type="button" disabled={!onOpenTemplate} onClick={() => onOpenTemplate?.(template._id)} className="font-semibold text-ink hover:text-pine hover:underline">
                        {templateTitle(template)} · {template.language === "ar" ? "العربية" : "English"}
                      </button>
                      <p className={cx("mt-1 text-sm leading-6", blocker.tone === "warn" ? "text-warn" : "text-no")}>
                        {blocker.text}
                      </p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ))}

      {step === 1 && (
        <div className="space-y-2">
          <div role="radiogroup" aria-label="المستلمون" className="space-y-2">
            {testMode && (
              <div className="rounded-xl border border-pine bg-pine-soft/50">
                <div role="radio" aria-checked className="flex min-h-13 w-full items-center gap-3 px-3.5 py-2">
                  <Radio on />
                  <span className="flex-1 text-[15px] font-medium">{AUDIENCE_LABEL.test}</span>
                  <span className="text-[13px] text-muted">
                    <span className="num">{testNumbers.length}</span>
                  </span>
                </div>
                <ul className="space-y-1 px-3.5 pb-3 text-[14px] text-ink-2">
                  {!testNumbers.length && <li>لم تُضبط أرقام التجربة.</li>}
                  {testNumbers.map((r) => (
                    <li key={r.phone}><bdi>{toLocalPhone(r.phone)}</bdi></li>
                  ))}
                </ul>
              </div>
            )}
            {(Object.keys(AUDIENCE_LABEL) as AudienceKind[]).filter((k) => k !== "test" && testMode === false).map((k) => {
              const a: Audience = k === "failed" ? { kind: k, campaignId: audience.campaignId } : { kind: k };
              const n = k === "all" ? contacts?.length : k === "selected" ? selected.length : undefined;
              // Across campaigns a contact can have multiple failures. Count failed messages here.
              const failed = a.campaignId ? withFailed.find(c => c._id === a.campaignId)?.counts.failed : failedTotal;
              const count = n !== undefined ? contactsText(n) : k === "failed" && campaigns && failed !== undefined ? messagesText(failed) : undefined;
              const sel = audience.kind === k;
              return (
                <div key={k} className={cx("rounded-xl border transition-colors", sel ? "border-pine bg-pine-soft/50" : "border-line")}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={sel}
                    onClick={() => setAudience(a)}
                    className="flex min-h-13 w-full items-center gap-3 px-3.5 py-2 text-start"
                  >
                    <Radio on={sel} />
                    <span className="flex-1 text-[15px] font-medium">{AUDIENCE_LABEL[k]}</span>
                    {count && (
                      <span className="shrink-0 text-[15px] font-medium text-ink-2 tabular-nums">{count}</span>
                    )}
                  </button>
                  {k === "failed" && sel && (
                    <div className="px-3.5 pb-3">
                      <select
                        aria-label="الحملة"
                        className="field"
                        value={audience.campaignId ?? ""}
                        onChange={(e) => setAudience({ kind: "failed", campaignId: (e.target.value || undefined) as Id<"campaigns"> | undefined })}
                      >
                        <option value="">في كل الحملات{failedTotal ? ` (${failedTotal})` : ""}</option>
                        {withFailed.map((x) => (
                          <option key={x._id} value={x._id}>
                            {campaignTitle(x)} · {formatStamp(x.createdAt)} ({x.counts.failed})
                          </option>
                        ))}
                      </select>
                      <p className="hint">
                        {withFailed.length === 0
                          ? "لا توجد حملة فيها رسائل فشلت."
                          : "في «كل الحملات» يُحسب آخر إرسال لكل مستلم: من فشل ثم وصلته رسالة لاحقًا لا يدخل. ومن وصله هذا القالب من قبل يُتخطّى كالعادة."}
                      </p>
                    </div>
                  )}
                  {k === "selected" && sel && (
                    <ContactPicker contacts={contacts} selected={selected} onChange={setSelected} />
                  )}
                </div>
              );
            })}
          </div>
          {testMode === undefined ? <Spinner /> : testMode ? (
            <p className="hint">وضع التجربة مفعّل. يُرسل القالب فعليًا إلى أرقام التجربة المسجّلة ضمن جهات الاتصال فقط.</p>
          ) : (
            <p className="text-[15px] leading-6 font-medium text-ink-2">يُستبعد كل من أُرسل إليه هذا القالب أو حُجز له في حملة أخرى.</p>
          )}
          <TimingPicker value={times} onChange={setTimes} />
          <div className="flex justify-between gap-2 pt-2">
            <Button variant="secondary" onClick={() => setStep(0)}>
              السابق
            </Button>
            <Button className="flex-1 sm:max-w-60" disabled={!selectedAvailable || needsContacts || testMode === undefined || !!timingError} onClick={() => loadPreview()}>
              معاينة <ChevronLeft className="size-5" aria-hidden />
            </Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div>
          {preview === null ? (
            <div className="flex flex-col items-center gap-3 py-12 text-[14px] text-muted">
              <Spinner className="size-6" />
              نراجع المستلمين وحالة واتساب…
            </div>
          ) : (
            <div className="mx-auto max-w-xl space-y-4">
              <div ref={reviewTop} tabIndex={-1} className="scroll-mt-16 outline-none" aria-hidden={!staleNote}>
                {staleNote && (
                  <p role="status" className="rounded-xl border border-info/30 bg-info-soft px-3.5 py-3 text-[14px] leading-6 text-info">
                    تغيّرت البيانات منذ المعاينة السابقة، فحدّثناها. راجعها ثم أرسل.
                  </p>
                )}
              </div>
              <div className="rounded-xl bg-paper px-4 py-3">
                <p className="text-base font-semibold text-ink">{tpl ? templateTitle(tpl) + (tpl.language === "ar" ? " · العربية" : " · English") : "القالب"}</p>
                <TimingSummary timing={timing} />
                {preview.testModeLimited || settings?.testMode ? (
                  <div className="mt-1 flex items-start gap-2 text-sm text-warn">
                    <FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <p>
                      {preview.count ? "سيُرسل إلى أرقام التجربة فقط" : "لا يوجد مستلمون في وضع التجربة"}
                      {audience.kind !== "test" && preview.audienceCount !== undefined && preview.audienceCount !== preview.count && (
                        <span className="block">في هذه المجموعة {contactsText(preview.audienceCount)} لن يصلهم شيء الآن.</span>
                      )}
                    </p>
                  </div>
                ) : (
                  <div className="my-2 border-t border-line pt-2">
                    <p className="flex flex-wrap items-baseline justify-between gap-x-2 text-base font-medium">
                      المستلمون
                      <strong className="text-xl text-pine-ink">{contactsText(preview.count)}</strong>
                    </p>
                    <p className="text-[15px] leading-6 text-ink-2">{audienceText(audience, campaigns)}</p>
                  </div>
                )}
                {!!preview.stopped && <p className="text-sm text-muted">استبعدنا {contactsText(preview.stopped)} أوقفوا الرسائل التسويقية.</p>}
                {!!preview.blocked && <p className="text-sm text-muted">استبعدنا {contactsText(preview.blocked)} بسبب الحظر أو تغيّر المعرّف.</p>}
                {!!preview.incomplete?.length && (
                  <details className="rounded-xl bg-warn-soft p-3 text-sm text-warn">
                    <summary className="cursor-pointer font-semibold">استبعدنا {contactsText(preview.incomplete.length)} لنقص بيانات القالب</summary>
                    <ul className="mt-2 max-h-48 overflow-y-auto">{preview.incomplete.map(g => (
                      <li key={g.phone}>{g.name} · <bdi>{toLocalPhone(g.phone)}</bdi> — {g.missing.join("، ")}</li>
                    ))}</ul>
                  </details>
                )}
                {preview.alreadySent > 0 && (
                  <p className="text-[15px] leading-6 text-ink-2">استبعدنا {contactsText(preview.alreadySent)} لسبق إرسال الرسالة أو حجزها للإرسال.</p>
                )}
              </div>
              <CampaignHealth preview={preview} marketing={tpl?.metaCategory === "MARKETING"} />
              {preview.samples.length > 0 ? (
                <ContactPreview preview={preview} template={tpl} />
              ) : (
                <p className="text-[15px] text-muted">لا توجد جهات اتصال متاحة لهذا الإرسال.</p>
              )}
              {preview.count > 0 && !preview.health?.blocked && (
                <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-line px-3.5 py-3">
                  <CampaignCheck checked={checked} onChange={setChecked} />
                  <span className="text-[15px] leading-6">
                    {timing.scheduledAt ? "راجعت النص والمستلمين وموعد الإرسال." : "راجعت النص والمستلمين، وأريد الإرسال الآن."}
                    {staleNote && !checked && (
                      // Repeat the reason by the confirmation checkbox.
                      <span className="mt-1 block text-[13px] leading-5 font-medium text-info">
                        أزلنا العلامة لأن البيانات تغيّرت بعد معاينتك؛ راجع المعاينة الجديدة ثم ضعها من جديد.
                      </span>
                    )}
                  </span>
                </label>
              )}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-start sm:justify-between">
                <Button variant="secondary" size="lg" onClick={() => setStep(1)}>
                  السابق
                </Button>
                {preview.count > 0 && !preview.health?.blocked && (
                  <div className="flex flex-col gap-1 sm:items-end">
                    <Button
                      size="lg"
                      className="w-full sm:w-auto"
                      disabled={!checked}
                      icon={<SendIcon className="size-[18px] -scale-x-100" />}
                      onClick={() => setConfirm(true)}
                    >
                      {sendLabel(preview, timing.scheduledAt)}
                    </Button>
                    {!checked && <p className="text-center text-[13px] text-muted sm:text-end">ضع علامة المراجعة أعلاه أولًا.</p>}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {preview && templateId && (
        <ConfirmSheet
          open={confirm}
          onClose={() => setConfirm(false)}
          title={timing.scheduledAt ? "جدولة الإرسال؟" : "بدء الإرسال؟"}
          confirmLabel={sendLabel(preview, timing.scheduledAt)}
          text={
            <>
              <p>
                تُرسل {tpl ? `رسالة «${templateTitle(tpl)}»` : "الرسالة"} إلى{" "}
                <strong className="text-ink">{preview.testModeLimited ? "أرقام التجربة" : contactsText(preview.count)}</strong> على دفعات.
                يمكنك إيقافها مؤقتًا في أي وقت، لكن ما وصل إلى واتساب لا يُسترجع.
              </p>
              <TimingSummary timing={timing} />
              {preview.testModeLimited && <p className="mt-2 font-medium text-brass-ink">وضع التجربة مفعّل: تذهب إلى أرقام التجربة فقط.</p>}
            </>
          }
          onConfirm={async () => {
            try {
              const id = await start({ templateId: templateId as Id<"templates">, audience, previewToken: preview.previewToken ?? "", ...timing });
              toast.ok(timing.scheduledAt ? "جُدولت الحملة" : "بدأ الإرسال");
              setConfirm(false);
              setStep(0);
              setPreview(null);
              onOpenCampaign(id);
            } catch (e) {
              if (/المعاينة/.test(errorText(e))) {
                // the list, the template or test mode changed: show the fresh preview instead
                setConfirm(false);
                setStaleNote(true);
                void loadPreview(true);
                return;
              }
              toast.error(e);
              throw e;
            }
          }}
        />
      )}
    </Panel>
  );
}

function ContactPicker({ contacts, selected, onChange }: {
  contacts?: Doc<"contacts">[];
  selected: Id<"contacts">[];
  onChange: (ids: Id<"contacts">[]) => void;
}) {
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  if (!contacts) return <ListSkeleton rows={3} />;
  const rows = contacts.filter(c => !query || c.name.toLowerCase().includes(query) || c.phone.includes(query));
  const chosen = new Set(selected);
  return (
    <div className="space-y-2 px-3.5 pb-3.5">
      <input className="field" type="search" value={filter} onChange={e => setFilter(e.target.value)}
        aria-label="البحث عن جهة اتصال" placeholder="ابحث بالاسم أو الرقم" />
      <div className="flex items-center gap-3">
        <button className="min-h-10 text-sm text-pine" type="button" disabled={!rows.length}
          onClick={() => onChange([...new Set([...selected, ...rows.map(c => c._id)])])}>تحديد النتائج ({rows.length})</button>
        <button className="min-h-10 text-sm text-muted" type="button" disabled={!selected.length}
          onClick={() => onChange([])}>إلغاء التحديد</button>
      </div>
      <div className="max-h-64 divide-y divide-line overflow-y-auto" role="group" aria-label="تحديد المستلمين">
        {rows.map(c => (
          <label key={c._id} className="flex min-h-11 cursor-pointer items-center gap-2">
            <CampaignCheck checked={chosen.has(c._id)}
              onChange={on => onChange(on ? [...selected, c._id] : selected.filter(id => id !== c._id))} />
            <span className="min-w-0 flex-1 break-words">{c.name}</span>
            <bdi className="text-sm text-muted">{toLocalPhone(c.phone)}</bdi>
          </label>
        ))}
        {!rows.length && <p className="hint">لا توجد جهات اتصال مطابقة.</p>}
      </div>
    </div>
  );
}

/** The final button's words, with correct Arabic number agreement. */
function sendLabel(p: CampaignPreview, scheduledAt?: number): string {
  if (scheduledAt) return p.testModeLimited ? "جدولة تجربة" : `جدولة الإرسال إلى ${contactsText(p.count)}`;
  return p.testModeLimited ? "إرسال إلى أرقام التجربة" : `إرسال إلى ${contactsText(p.count)}`;
}

function Radio({ on }: { on: boolean }) {
  return (
    <span className={cx("flex size-5 shrink-0 items-center justify-center rounded-full border-2", on ? "border-pine" : "border-line-strong")} aria-hidden>
      {on && <span className="size-2.5 rounded-full bg-pine" />}
    </span>
  );
}

function TemplateOption({ t, selected, onSelect }: { t: Template; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cx(
        "flex w-full items-start gap-3 rounded-xl border px-3.5 py-3 text-start transition-colors",
        selected ? "border-pine bg-pine-soft/50" : "border-line hover:bg-paper",
      )}
    >
      <span className="mt-1">
        <Radio on={selected} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">{templateTitle(t)} · {t.language === "ar" ? "العربية" : "English"}</span>
        <span className="mt-0.5 line-clamp-2 text-[14px] leading-7 text-ink-2">
          <BodyWithName body={t.bodyText} />
        </span>
        {t.buttons.length > 0 && (
          <span className="mt-1 block text-[13px] text-muted">أزرار: {t.buttons.map((x) => x.text).join("، ")}</span>
        )}
      </span>
    </button>
  );
}

/* ---------------- Past campaigns ---------------- */

export function CampaignProgress({ c }: { c: Campaign }) {
  const done = c.counts.sent + c.counts.delivered + c.counts.read;
  return (
    <span className="inline-flex flex-wrap gap-x-3 text-[13px] text-muted">
      <span className="whitespace-nowrap">
        أُرسلت <span className="font-semibold text-ink tabular-nums">{done}</span> من <span className="tabular-nums">{c.counts.total}</span>
      </span>
      {c.counts.accepted > 0 && <span>بانتظار الإرسال {c.counts.accepted}</span>}
      {c.counts.held > 0 && <span className="text-warn">قيد المراجعة {c.counts.held}</span>}
      {c.counts.failed > 0 && (
        <span className="whitespace-nowrap text-no">
          فشلت <span className="tabular-nums">{c.counts.failed}</span>
        </span>
      )}
      {c.counts.uncertain > 0 && (
        <span className="whitespace-nowrap text-warn">
          غير مؤكدة <span className="tabular-nums">{c.counts.uncertain}</span>
        </span>
      )}
    </span>
  );
}

function PastCampaigns({ onOpenCampaign }: Pick<SendScreenProps, "onOpenCampaign">) {
  const campaigns = useCampaigns();
  return (
    <section className="mt-8">
      <h2 className="section-title mb-2">الحملات</h2>
      {campaigns === undefined ? (
        <ListSkeleton rows={2} />
      ) : campaigns.length === 0 ? (
        <p className="rounded-card border border-dashed border-line-strong px-4 py-6 text-center text-[14px] text-muted">
          لم تُرسل أي حملة بعد.
        </p>
      ) : (
        <ul className="workspace-list">
          {campaigns.map((c) => (
            <li key={c._id}>
              <button type="button" onClick={() => onOpenCampaign(c._id)} className="flex w-full items-center gap-3 px-4 py-3.5 text-start hover:bg-paper">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-pine-soft text-pine">
                  <Users className="size-5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="[overflow-wrap:anywhere] text-[15px] font-semibold">{campaignTitle(c)}</span>
                    <span className="text-[13px] text-muted">{audienceText(c.audience)}</span>
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-2">
                    <Badge tone={CAMPAIGN_STATUS_TONE[c.status]} dot>
                      {campaignState(c, CAMPAIGN_STATUS_LABEL[c.status])}
                    </Badge>
                    {c.testMode && <span className="rounded-full border border-line-strong px-2 py-0.5 text-sm text-ink-2">تجربة</span>}
                    <span className="basis-full"><CampaignProgress c={c} /></span>
                  </span>
                </span>
                <span className="max-w-[25%] shrink-0 text-xs text-muted">{formatStamp(c.status === "queued" ? c.scheduledAt ?? c.createdAt : c.createdAt)}</span>
                <ChevronLeft className="size-5 shrink-0 text-muted" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ---------------- Test send ---------------- */

function TestSendSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const templates = useTemplates();
  const settings = useQuery(api.settings.get, {});
  const testSend = useAction(api.campaigns.testSend);
  const [to, setTo] = useState("");
  const recipients = settings?.testRecipients ?? [];
  const target = recipients.find(r => r.phone === to)?.phone ?? recipients[0]?.phone;
  const { run, busy, report } = useRun();
  const approved = templates?.filter((t) => t.status === "APPROVED") ?? [];
  const [templateId, setTemplateId] = useState<string>("");
  const [name, setName] = useState("مستلم تجربة");
  const tpl = approved.find((t) => t._id === templateId) ?? approved.find((t) => !templateBlockedReason(t));

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="إرسال تجريبي"
      footer={
        <Button
          className="w-full"
          disabled={!tpl || !name.trim() || !target || !settings?.testMode || !!templateBlockedReason(tpl)}
          busy={busy === "test"}
          icon={<SendIcon className="size-[18px]" />}
          onClick={async () => {
            if (!tpl || !target) return;
            try {
              const r = await run("test", () => testSend({ templateId: tpl._id as Id<"templates">, sampleName: name.trim(), to: target }));
              report(r, "أُرسلت الرسالة التجريبية");
              if (r.status === "sent" || r.status === "held" || r.status === "accepted") onClose();
            } catch {
              /* toast shown */
            }
          }}
        >
          أرسل إلى رقم التجربة
        </Button>
      }
    >
      <div className="space-y-4">
        {!settings?.testMode ? <p className="hint">فعّل وضع التجربة قبل الإرسال التجريبي.</p>
          : !recipients.length ? <p className="hint">لم تُضبط أرقام التجربة.</p> : (
            <Field label="رقم التجربة">
              {id => <select id={id} className="field" value={target} onChange={e => setTo(e.target.value)}>
                {recipients.map(r => <option key={r.phone} value={r.phone}>{toLocalPhone(r.phone)}</option>)}
              </select>}
            </Field>
          )}
        {approved.length === 0 ? (
          <p className="rounded-xl bg-sunk px-3.5 py-3 text-[14px] text-ink-2">لا يوجد قالب معتمد بعد.</p>
        ) : (
          <>
            <Field label="القالب">
              {(id) => (
                <select id={id} className="field" value={tpl?._id} onChange={(e) => setTemplateId(e.target.value)}>
                  {approved.map((t) => (
                    <option key={t._id} value={t._id} disabled={!!templateBlockedReason(t)}>
                      {templateTitle(t)} · {t.language === "ar" ? "العربية" : "English"}
                      {templateBlockedReason(t) ? ` (غير متاح الآن: ${templateBlockedReason(t)})` : ""}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="الاسم في الرسالة">
              {(id) => <input id={id} className="field" value={name} onChange={(e) => setName(e.target.value)} />}
            </Field>
            {tpl && (
              <ChatBackdrop>
                <TemplateBubble t={tpl} name={name || "اسم المستلم"} />
              </ChatBackdrop>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
