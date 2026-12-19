import { useEffect, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { AlertTriangle, ArrowRight, ChevronLeft, HelpCircle, Pause, Play, RotateCcw, ShieldCheck, X } from "lucide-react";
import { useTemplates } from "./TemplateData";
import { Badge, Button, ConfirmSheet, EmptyState, ErrorNote, ListSkeleton, Panel, Segmented, Sheet, Spinner } from "../components/ui";
import { errorText } from "../lib/errors";
import { useRun, useToast } from "../components/toast";
import { StateIcon, StatePill } from "../components/status";
import { MessageTimeline } from "../components/MessageTimeline";
import { ChatBackdrop, TemplateBubble } from "../components/WaBubble";
import { contactsText, messagesText } from "../lib/arabic";
import { cx, formatDateTime, toLocalPhone } from "../lib/format";
import { CAMPAIGN_STATUS_LABEL, CAMPAIGN_STATUS_TONE, PIPELINE, RECIPIENT_STATUS_LABEL, STATUS_BG } from "../lib/labels";
import { arabicError } from "../lib/metaErrors";
import type { Campaign, PendingTemplate, Recipient, RecipientStatus } from "../lib/types";
import { audienceText, campaignState, campaignTitle, TimingSummary } from "./CampaignOptions";
import { CampaignReport } from "./CampaignReport";

export const RESEND_PHRASE = "إعادة الإرسال";

/** Blocked and uncertain rows share their explanation: group them so it is written once. */
function sharedNotes(rows: Recipient[]) {
  const groups = new Map<string, { key: string; status: "blocked" | "uncertain"; text: string; count: number }>();
  for (const r of rows) {
    if (r.closedUncertain || (r.status !== "blocked" && r.status !== "uncertain")) continue;
    const text = r.errorArabic ?? arabicError(r.errorCode, r.errorMessage, r.status);
    const key = `${r.status}|${text}`;
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { key, status: r.status, text, count: 1 });
  }
  return [...groups.values()];
}

/** Says what actually changed; never claims the text changed when only the buttons or the approval did. */
function ChangeSummary({ snap }: { snap: PendingTemplate }) {
  const text = snap.cause.includes("content");
  const buttons = snap.cause.includes("buttons");
  const approval = snap.cause.includes("approval");
  const line =
    text && buttons
      ? "تغيّر نص القالب وأزراره."
      : text
        ? "تغيّر نص القالب، والأزرار كما هي."
        : buttons
          ? "لم يتغيّر النص؛ تغيّرت الأزرار فقط."
          : "لم يتغيّر النص ولا الأزرار؛ انقطع اعتماد القالب ثم عاد.";
  return (
    <p className="text-[14px] font-medium text-ink">
      {line}
      {approval && (text || buttons) ? " وانقطع اعتماده ثم عاد." : ""}
    </p>
  );
}

export type CampaignScreenProps = {
  id: string;
  isAdmin: boolean;
  onBack: () => void;
  onOpenTemplate?: (templateId: string) => void;
};

export function CampaignScreen({ id, isAdmin, onBack, onOpenTemplate }: CampaignScreenProps) {
  const campaignId = id as Id<"campaigns">;
  const campaign = useQuery(api.campaigns.get, { id: campaignId });
  const failures = useQuery(api.campaigns.failures, campaign?.counts.failed ? { id: campaignId } : "skip");
  const templates = useTemplates();
  const tpl = templates?.find(t => t._id === campaign?.templateId);
  const c: Campaign | null | undefined = campaign && { ...campaign, ...failures, templateTitle: tpl?.title };
  const settings = useQuery(api.settings.get, {});
  const [filter, setFilter] = useState<RecipientStatus | undefined>(undefined);
  const recipients = useQuery(api.campaigns.recipients, { campaignId, status: filter });
  const pause = useMutation(api.campaigns.pause);
  const cancel = useMutation(api.campaigns.cancel);
  const retryFailed = useMutation(api.campaigns.retryFailed);
  const acceptTemplateChange = useMutation(api.campaigns.acceptTemplateChange);
  const resolveUncertain = useMutation(api.campaigns.resolveUncertain);
  const preflight = useAction(api.whatsapp.graph.preflight);
  const resumeCampaign = useMutation(api.campaigns.resume);
  const resumeAfterCheck = async () => {
    await preflight({});
    return resumeCampaign({ campaignId });
  };
  const { act, run, busy } = useRun();
  const toast = useToast();
  const [askResend, setAskResend] = useState(false);
  const [askResume, setAskResume] = useState(false);
  const [askCancel, setAskCancel] = useState(false);
  // the accept sheet shows (and sends back) the snapshot it was opened with, never a later one
  const [acceptSnap, setAcceptSnap] = useState<PendingTemplate | null>(null);
  const [changedAgain, setChangedAgain] = useState(false);
  // "changed again": the sheet stays open, says so under its title, and swaps in the newer snapshot when it arrives
  const [awaitingNew, setAwaitingNew] = useState<string | null>(null);
  const [view, setView] = useState<"after" | "before">("after");
  const [sheetTop, setSheetTop] = useState(0);
  const latest = c?.pendingTemplate ?? null;
  useEffect(() => {
    if (awaitingNew && latest && `${latest.revision}:${latest.approvalRevision}:${latest.contentHash}` !== awaitingNew) {
      setAcceptSnap(latest);
      setAwaitingNew(null);
      setView("after");
      setSheetTop((n) => n + 1);
    }
  }, [latest, awaitingNew]);
  const [timeline, setTimeline] = useState<Recipient | null>(null);

  if (c === undefined)
    return (
      <div className="flex justify-center py-20">
        <Spinner className="size-7" />
      </div>
    );
  if (c === null)
    return (
      <EmptyState
        icon={<X className="size-6" />}
        title="الحملة غير موجودة"
        action={
          <button type="button" onClick={onBack} className="font-medium text-pine">
            العودة إلى الإرسال
          </button>
        }
      />
    );

  const k = c.counts;
  const processed = k.total - k.queued - k.sending;
  const running = c.status === "running" || c.status === "queued";
  // only definite failures without a WhatsApp id can be retried; the button names that exact number
  const closed = !!c.endReason || (!!c.expiresAt && c.expiresAt <= Date.now());
  const retryable = closed ? 0 : c.retryableFailed ?? 0;
  // the server refuses to resume, retry or resend a real campaign while test mode is on
  const lockedByTestMode = !!settings?.testMode && !c.testMode;
  // one line per reason a failed row is not retried; with the retry count they add up to the failed tile
  const nr = c.notRetryable;
  const notRetried: Array<[number, string]> = nr
    ? [
        [nr.closedNoResend, "أُغلقت دون إعادة إرسال"],
        [nr.sentInOtherCampaign, "سبق إرسالها في حملة أخرى"],
        [nr.mayHaveArrived, "ربما وصلت في محاولة سابقة"],
        [nr.restricted ?? 0, "محظور أو أوقف الرسائل التسويقية"],
        [nr.contactChanged, "تغيّر رقم المستلم أو حُذف"],
        [nr.deliveryFailedAfterAccept, "قبلها واتساب ثم تعذّر توصيلها"],
        [nr.pendingInOtherCampaign ?? 0, "في قائمة الإرسال في حملة أخرى"],
      ]
    : [
        [c.failedClosedNoResend ?? 0, "أُغلقت دون إعادة إرسال"],
        [c.failedDuplicateBlocked ?? 0, "سبق إرسالها في حملة أخرى"],
      ];
  const notRetriedLines = notRetried.filter(([n]) => n > 0);
  const showNotRetried = isAdmin && !lockedByTestMode && k.failed > 0 && notRetriedLines.length > 0;
  const changePending = !!c.templateChangePending;
  const pt = c.pendingTemplate ?? null;
  const notApproved = !!pt && pt.status !== "APPROVED";
  const buttonsUnconfirmed = !!tpl?.buttonsPending;
  const CAUSE_TEXT: Record<string, string> = {
    content: "تغيّر نص القالب",
    buttons: "تغيّرت أزرار القالب",
    approval: "انقطع اعتماد القالب ثم عاد",
  };
  const openAccept = () => {
    setChangedAgain(false);
    setAwaitingNew(null);
    setView("after");
    setAcceptSnap(pt);
  };
  const closeAccept = () => {
    setAcceptSnap(null);
    setAwaitingNew(null);
  };
  const accept = async () => {
    if (!acceptSnap) return;
    try {
      await acceptTemplateChange({
        campaignId,
        revision: acceptSnap.revision,
        approvalRevision: acceptSnap.approvalRevision,
        contentHash: acceptSnap.contentHash,
      });
      toast.ok("اعتُمد النص الجديد. يمكنك الاستئناف الآن.");
      closeAccept();
    } catch (e) {
      if (/مرة أخرى/.test(errorText(e))) {
        // the template moved on while the sheet was open: keep it open, say so inside, and wait for the new version.
        // the confirm button stays off until it arrives, so the second review is an explicit new press
        setAwaitingNew(`${acceptSnap.revision}:${acceptSnap.approvalRevision}:${acceptSnap.contentHash}`);
        setChangedAgain(true);
        setSheetTop((n) => n + 1);
        return;
      }
      toast.error(e);
      throw e;
    }
  };
  const future = !!c.scheduledAt && c.scheduledAt > Date.now();
  const resumeLabel = future ? "استئناف الجدولة" : `استئناف الإرسال (${k.queued} في الانتظار)`;
  const resume = () => act("resume", resumeAfterCheck, "استُؤنف الإرسال");
  const retry = () =>
    run("retry", () => retryFailed({ campaignId }))
      .then((r) => {
        const n = r.requeued;
        const base = n ? `أُعيدت ${messagesText(n)} إلى قائمة الانتظار` : "لا رسائل يمكن إعادتها";
        // retrying never starts sending by itself: only "استئناف" does
        toast.ok(n && c.status !== "running" ? `${base}، الحملة ما زالت متوقفة. اضغط «استئناف» لإرسالها.` : base);
      })
      .catch(() => {});

  return (
    <>
      <header className="flex items-center gap-3 pt-6 pb-4 lg:pt-8 lg:pb-6">
        <button type="button"
          onClick={onBack}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-pine hover:bg-pine-soft"
          aria-label="العودة إلى الإرسال"
        >
          <ArrowRight className="size-5" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="page-title">{campaignTitle(c)}</h1>
          <p className="text-[13px] text-muted">
            {audienceText(c.audience)}، {formatDateTime(c.createdAt)}
          </p>
        </div>
      </header>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="space-y-4">
          <Panel className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={CAMPAIGN_STATUS_TONE[c.status]} dot>
                {campaignState(c, CAMPAIGN_STATUS_LABEL[c.status])}
              </Badge>
              {c.testMode && <Badge tone="brass">أُنشئت في وضع التجربة</Badge>}
              {c.status === "running" && <Spinner className="size-4" />}
            </div>
            <TimingSummary timing={c} />
            <p className="mt-3 text-[20px] leading-8 font-semibold">
              تمت معالجة <span className="num">{processed}</span> من <span className="num">{k.total}</span>
            </p>
            <div
              className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-st-queued"
              role="img"
              aria-label={PIPELINE.filter((s) => k[s] > 0)
                .map((s) => `${RECIPIENT_STATUS_LABEL[s]} ${k[s]}`)
                .join("، ")}
            >
              {k.total > 0 &&
                PIPELINE.filter((s) => s !== "queued" && k[s] > 0).map((s) => (
                  <div key={s} className={STATUS_BG[s]} style={{ width: `${(k[s] / k.total) * 100}%` }} />
                ))}
            </div>
            {c.status === "paused" && c.pausedReason && !changePending && (
              <p className="mt-3 text-[14px] leading-6 text-warn">سبب الإيقاف: {c.pausedReason}</p>
            )}
            {changePending && (
              <div className="mt-4 rounded-xl border border-warn/40 bg-warn-soft p-3.5 text-[14px] leading-6">
                <p className="font-semibold text-warn">تغيّر القالب بعد المراجعة</p>
                {pt && pt.cause.length > 0 && (
                  <ul className="mt-1 list-inside list-disc text-ink-2">
                    {pt.cause.map((x) => (
                      <li key={x}>{CAUSE_TEXT[x] ?? x}</li>
                    ))}
                  </ul>
                )}
                <p className="mt-1 text-ink-2">
                  أوقفنا الإرسال قبل الرسالة التالية، ولم يُرسل شيء بالقالب الجديد. راجعه، ثم اعتمده لهذه الحملة أو أنشئ إرسالًا جديدًا.
                </p>
                {changedAgain && <p className="mt-2 font-semibold text-no">تغيّر القالب مرة أخرى، راجعه من جديد.</p>}
                {notApproved && (
                  <p className="mt-2 rounded-lg bg-surface/70 px-3 py-2 font-medium text-no">
                    القالب غير معتمد حاليًا. لا يمكن اعتماده لهذه الحملة حتى تعتمده واتساب من جديد.
                  </p>
                )}
                {!notApproved && buttonsUnconfirmed && (
                  <p className="mt-2 rounded-lg bg-surface/70 px-3 py-2 font-medium text-no">
                    غيّرت واتساب أزرار القالب: أكّد وظيفة كل زر في صفحة القالب أولًا.
                  </p>
                )}
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  {onOpenTemplate && <button type="button"
                    onClick={() => onOpenTemplate(c.templateId)}
                    className="inline-flex min-h-11 items-center justify-center rounded-xl border border-line-strong bg-surface px-4 text-[15px] font-medium text-ink hover:bg-pine-soft/40"
                  >
                    عرض القالب
                  </button>}
                  {isAdmin && !notApproved && !buttonsUnconfirmed && (
                    <Button className="w-full sm:w-auto" disabled={!pt} onClick={openAccept}>
                      اعتماد النص الجديد لهذه الحملة
                    </Button>
                  )}
                </div>
              </div>
            )}
            {isAdmin && lockedByTestMode && (c.status === "paused" || retryable > 0) && (
              <p className="mt-4 rounded-lg bg-brass-soft px-3 py-2.5 text-[14px] leading-6 text-brass-ink">
                وضع التجربة مفعّل، فلا يمكن استئناف هذه الحملة الحقيقية ولا إعادة إرسال رسائلها.
              </p>
            )}
            {isAdmin && !closed && (!lockedByTestMode || running) && (running || c.status === "paused" || retryable > 0) && (
              <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                {running ? (
                  <Button
                    variant="secondary"
                    className="w-full sm:w-auto"
                    busy={busy === "pause"}
                    icon={<Pause className="size-[18px]" />}
                    onClick={() => act("pause", () => pause({ campaignId }), "أُوقف الإرسال مؤقتًا")}
                  >
                    إيقاف مؤقت
                  </Button>
                ) : c.status === "paused" && !changePending ? (
                  <Button
                    className="w-full sm:w-auto"
                    busy={busy === "resume"}
                    icon={<Play className="size-[18px]" />}
                    // a live campaign reaches real contacts: confirm first
                    onClick={() => (c.testMode ? resume() : setAskResume(true))}
                  >
                    {resumeLabel}
                  </Button>
                ) : null}
                {retryable > 0 && (
                  <Button
                    variant="secondary"
                    className="w-full sm:w-auto"
                    busy={busy === "retry"}
                    icon={<RotateCcw className="size-[18px]" />}
                    onClick={retry}
                  >
                    إعادة إرسال الفاشلة ({messagesText(retryable)})
                  </Button>
                )}
              </div>
            )}
            {isAdmin && !closed && c.status !== "done" && k.queued > 0 && (
              <Button variant="ghost" size="sm" className="mt-2 text-no" onClick={() => setAskCancel(true)}>
                إلغاء الرسائل المنتظرة
              </Button>
            )}
            {showNotRetried && (
              // explains why the failed tile and the retry count differ
              <div className="mt-3 text-[15px] leading-6 text-ink-2">
                <p>{retryable > 0 ? "لا تُعاد مع البقية:" : "لا يُعاد إرسال الفاشلة:"}</p>
                <ul className="mt-0.5 space-y-0.5">
                  {notRetriedLines.map(([n, why]) => (
                    <li key={why}>
                      <span className="font-semibold text-ink-2 tabular-nums">{n}</span> {why}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Panel>

          {k.uncertain > 0 && (
            <section className="rounded-card border border-st-uncertain/50 bg-warn-soft/60 p-4" aria-labelledby="uncertain-title">
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-st-uncertain/20 text-warn">
                  <HelpCircle className="size-5" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 id="uncertain-title" className="text-[17px] font-bold text-ink">
                    نتيجة الإرسال غير مؤكدة: <span className="num">{k.uncertain}</span>
                  </h2>
                  <p className="mt-1 text-[15px] leading-6 text-ink-2">
                    لم يصلنا ردّ واتساب. قد تكون الرسائل وصلت، لذلك لن نعيد إرسالها تلقائيًا. تحقّق مع المستلمين إن أمكن.
                  </p>
                </div>
              </div>
              {isAdmin ? (
                <div className="mt-3 flex flex-col gap-2">
                  <Button
                    variant="secondary"
                    className="w-full border-warn/50! text-[16px]! font-semibold!"
                    icon={<ShieldCheck className="size-5 text-pine" aria-hidden />}
                    busy={busy === "noresend"}
                    onClick={() =>
                      run("noresend", () => resolveUncertain({ campaignId, as: "failed_no_resend" }))
                        .then((r) => toast.ok(`أُغلقت ${messagesText(r.resolved)} دون إعادة إرسال`))
                        .catch(() => {})
                    }
                  >
                    إغلاق دون إعادة إرسال ({messagesText(k.uncertain)})
                  </Button>
                  {closed ? (
                    <p className="text-[13px] leading-5 text-muted">انتهت الحملة، لا يمكن إعادة الإرسال.</p>
                  ) : lockedByTestMode ? (
                    <p className="text-[13px] leading-5 text-muted">إعادة الإرسال غير متاحة ما دام وضع التجربة مفعّلًا.</p>
                  ) : (
                    <Button variant="quiet" size="sm" className="w-full" disabled={busy === "noresend"} onClick={() => setAskResend(true)}>
                      <span className="flex items-center gap-2 text-[15px] font-medium text-warn">
                        <AlertTriangle className="size-4" aria-hidden />إعادة الإرسال مع احتمال التكرار
                      </span>
                    </Button>
                  )}
                </div>
              ) : (
                <p className="mt-3 text-[13px] text-muted">القرار فيها للمشرف.</p>
              )}
            </section>
          )}

          <section aria-label="الأعداد حسب الحالة">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="section-title">حالة الرسائل</h2>
              <span className="text-[15px] font-medium text-pine-ink">وصلت أو قُرئت · {k.delivered + k.read} من {k.total}</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
            {PIPELINE.filter(s => k[s] > 0 || s === filter).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={filter === s}
                onClick={() => setFilter(filter === s ? undefined : s)}
                className={cx(
                  "flex min-h-14 min-w-0 flex-wrap items-center justify-between gap-1 rounded-xl border px-3 py-2 text-start transition-colors last:odd:col-span-full",
                  filter === s ? "border-pine bg-pine-soft" : "border-line bg-surface hover:border-line-strong",
                )}
              >
                <span className="flex max-w-full items-center gap-1.5 text-[16px] leading-6 font-semibold text-ink">
                  <StateIcon state={s} className="size-5 shrink-0" />
                  <span>{s === "sent" ? "بانتظار الوصول" : RECIPIENT_STATUS_LABEL[s]}</span>
                </span>
                <span className={cx("text-xl font-bold tabular-nums", s === "failed" ? "text-no" : s === "uncertain" || s === "held" ? "text-warn" : "text-ink")}>{k[s]}</span>
              </button>
            ))}
            </div>
          </section>
          {isAdmin && tpl && <CampaignReport title={tpl.title || tpl.name} key={c.templateId} templateId={c.templateId} marketing={tpl.metaCategory === "MARKETING"} />}
        </div>

        <section>
          <div className="mb-2 flex min-h-11 items-center justify-between">
            <h2 className="section-title">
              المستلمون{filter && <span className="font-normal text-muted">: {RECIPIENT_STATUS_LABEL[filter]}</span>}
            </h2>
            {filter && (
              <Button variant="ghost" size="sm" onClick={() => setFilter(undefined)}>
                عرض الكل
              </Button>
            )}
          </div>
          {recipients === undefined ? (
            <ListSkeleton rows={5} />
          ) : recipients.length === 0 ? (
            <p className="rounded-card border border-dashed border-line-strong px-4 py-6 text-center text-[14px] text-muted">
              لا أحد في هذه الحالة.
            </p>
          ) : (
            <>
            {/* the same long explanation is shown once per group here, not repeated under every row */}
            {sharedNotes(recipients).map((g) => (
              <div key={g.key} className="mb-2 space-y-1 rounded-xl bg-sunk px-3.5 py-3 text-[15px] leading-6 text-ink-2">
                <div className="flex items-center gap-2 font-semibold text-ink">
                  <StateIcon state={g.status} className="size-[18px]" />
                  {RECIPIENT_STATUS_LABEL[g.status]} · {messagesText(g.count)}
                </div>
                <p className="text-pretty">{g.text.replace(RECIPIENT_STATUS_LABEL[g.status] + ": ", "")}</p>
              </div>
            ))}
            <ul className="workspace-list">
              {recipients.map((r) => (
                <li key={r._id} className="px-4 py-3">
                  <button type="button" onClick={() => setTimeline(r)} className="flex w-full items-center gap-3 text-start">
                    {/* the number sits under the name, on the same edge */}
                    <span className="min-w-0 flex-1 text-start">
                      <span className="block text-[15px] leading-6 font-medium [overflow-wrap:anywhere]">{r.name}</span>
                      <bdi dir="ltr" className="block text-end text-sm text-muted tabular-nums">{toLocalPhone(r.phone)}</bdi>
                    </span>
                    {r.closedUncertain ? (
                      <StatePill state="uncertain" label="النتيجة غير معروفة" />
                    ) : (
                      <StatePill state={r.status} />
                    )}
                    <ChevronLeft className="size-5 shrink-0 text-muted" aria-hidden />
                  </button>
                  {r.closedUncertain ? (
                    <p className="mt-2 rounded-lg bg-sunk px-3 py-2 text-[13px] leading-5 text-ink-2">
                      لم يُعرف إن وصلت، وأُغلقت دون إعادة إرسال.
                    </p>
                  ) : r.status === "failed" && (
                    <ErrorNote
                      className="mt-2"
                      tone="no"
                      arabic={r.errorArabic ?? arabicError(r.errorCode, r.errorMessage, r.status)}
                      code={r.errorCode}
                      raw={r.errorMessage}
                    />
                  )}
                </li>
              ))}
            </ul>
            </>
          )}
        </section>
      </div>

      <MessageTimeline
        open={!!timeline}
        messageId={timeline?.messageId}
        title={timeline?.name}
        subtitle={timeline ? toLocalPhone(timeline.phone) : undefined}
        onClose={() => setTimeline(null)}
      />
      <Sheet
        open={!!acceptSnap}
        onClose={closeAccept}
        title="اعتماد النص الجديد لهذه الحملة؟"
        scrollKey={sheetTop}
        footer={
          <div className="flex gap-2">
            <Button
              className="flex-1"
              disabled={!acceptSnap || !!awaitingNew}
              busy={busy === "accept"}
              onClick={() => void run("accept", accept).catch(() => {})}
            >
              {changedAgain ? "اعتماد النسخة الجديدة" : "اعتماد هذا النص"}
            </Button>
            <Button variant="secondary" onClick={closeAccept}>
              إلغاء
            </Button>
          </div>
        }
      >
        {acceptSnap ? (
          <div className="space-y-3 text-[15px] leading-7 text-ink-2">
            {changedAgain && (
              <p role="alert" className="flex items-start gap-2 rounded-lg bg-no-soft px-3 py-2.5 text-[14px] leading-6 font-semibold text-no">
                {awaitingNew ? <Spinner className="mt-1 size-4 shrink-0 text-no" /> : <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden />}
                {awaitingNew ? "تغيّر القالب مرة أخرى؛ نجلب النسخة الجديدة…" : "تغيّر القالب مرة أخرى؛ راجع النسخة الجديدة"}
              </p>
            )}
            <ChangeSummary snap={acceptSnap} />
            {acceptSnap.reviewed && acceptSnap.cause.some((x) => x === "content" || x === "buttons") && (
              <Segmented<"after" | "before">
                label="أي نسخة"
                value={view}
                onChange={setView}
                options={[
                  { value: "after", label: "النص الجديد" },
                  { value: "before", label: "النص الذي راجعته" },
                ]}
              />
            )}
            {(() => {
              const shown = view === "before" && acceptSnap.reviewed ? acceptSnap.reviewed : acceptSnap;
              return (
                <>
                  <ChatBackdrop>
                    <TemplateBubble
                      t={{ bodyText: shown.bodyText, buttons: shown.buttons, header: tpl?.header, headerUrl: tpl?.headerUrl, footer: tpl?.footer }}
                      name={tpl?.exampleName || "اسم المستلم"}
                    />
                  </ChatBackdrop>
                  {shown.buttons.length > 0 && (
                    <ul className="space-y-1 text-[14px]">
                      {shown.buttons.map((x) => (
                        <li key={x.text}>
                          زر «{x.text}»: <bdi>{x.url ?? x.phone ?? x.code ?? x.flowId ?? (x.action === "none" ? "رد سريع" : x.action)}</bdi>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              );
            })()}
            <p className="text-[14px]">تُرسل بقية رسائل الحملة بالنسخة الجديدة بعد الاستئناف. ما أُرسل من قبل يبقى كما هو.</p>
          </div>
        ) : (
          <Spinner />
        )}
      </Sheet>
      <ConfirmSheet
        open={askCancel}
        onClose={() => setAskCancel(false)}
        title="إلغاء الرسائل المنتظرة؟"
        danger
        confirmLabel="إلغاء الإرسال"
        text="لن تُرسل رسائل الحملة المتبقية، ولا يمكن استئنافها بعد الإلغاء. الرسائل التي أُرسلت إلى واتساب لا يمكن استرجاعها."
        onConfirm={() => run("cancel", () => cancel({ campaignId }), "أُلغيت الرسائل المنتظرة")}
      />
      <ConfirmSheet
        open={askResume}
        onClose={() => setAskResume(false)}
        title={future ? "استئناف الجدولة؟" : "استئناف الإرسال للمستلمين؟"}
        confirmLabel={resumeLabel}
        text={<><p>تُرسل {messagesText(k.queued)} في الانتظار إلى مستلمين حقيقيين. ما يصل إلى واتساب لا يُسترجع.</p><TimingSummary timing={c} /></>}
        onConfirm={() => run("resume", resumeAfterCheck, "استُؤنف الإرسال")}
      />
      <ConfirmSheet
        open={askResend}
        onClose={() => setAskResend(false)}
        title="إعادة الإرسال مع احتمال التكرار؟"
        danger
        phrase={RESEND_PHRASE}
        confirmLabel={`أعد الإرسال إلى ${contactsText(k.uncertain)}`}
        text={
          <div className="space-y-2">
            <p className="rounded-xl bg-no-soft px-3 py-2.5 font-medium text-no">
              من وصلته الرسالة في المرة الأولى ستصله مرة ثانية.
            </p>
            <p>لا يُعاد الإرسال إلى رقم وصلته هذه الرسالة من حملة أخرى.</p>
          </div>
        }
        onConfirm={(typed) => run("resend", () => resolveUncertain({ campaignId, as: "resend", confirmPhrase: typed }), "أُعيدت إلى الانتظار للإرسال")}
      />
    </>
  );
}
