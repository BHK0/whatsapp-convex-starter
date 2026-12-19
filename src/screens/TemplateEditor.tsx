import { useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowRight, ChevronDown, Lock, Plus, Send, Trash2, X } from "lucide-react";
import { useTemplates, useTemplateActions } from "./TemplateData";
import {
  Button,
  ConfirmSheet,
  EmptyState,
  ErrorNote,
  Field,
  IconButton,
  Panel,
  Segmented,
  Sheet,
  Spinner,
  useAutoGrow,
} from "../components/ui";
import { useRun } from "../components/toast";
import { ChatBackdrop, COPY_CODE_LABEL, MessageText, TemplateBubble } from "../components/WaBubble";
// In the editor the variable is written as a readable token instead of {{1}}: «اسم المستلم». It is turned
// back into {{1}} for saving, so the stored text and what WhatsApp gets are unchanged.
import {
  BUTTON_TYPE_ICON,
  BUTTON_TYPE_LABEL,
  ButtonsEditor,
  CardsEditor,
  FIELD_TOKENS,
  buttonKind,
  buttonTarget,
  EDIT_TOKEN,
  FooterField,
  fromEditor,
  HeaderEditor,
  HeaderSummary,
  toEditor,
} from "./TemplateParts";
import { TEMPLATE_LANGUAGES, validateTemplate } from "../../convex/lib/templates";
import { templateTitle } from "../lib/labels";
import type { ButtonAction, MetaCategory, Template, TemplateInput } from "../lib/types";
import { BlockedLine, CategoryChangeNote, META_CATEGORY_LABEL, TemplateMeta, effectiveCategory, rejectReasonArabic } from "./TemplateMeta";

const BLANK: TemplateInput = {
  language: "ar",
  title: "",
  name: "",
  metaCategory: "MARKETING",
  bodyText: "",
  exampleName: "أبو محمد",
  buttons: [],
};

const NAME_RE = /^[a-z0-9_]{1,512}$/;
function autoName() {
  return `template_${Date.now().toString(36)}`;
}

type EditorProps = { id: string; isAdmin: boolean; onBack: () => void };

export function TemplateEditor(props: EditorProps) {
  return <TemplateSelection key={props.id} {...props} />;
}

function TemplateSelection({ id: initialId, isAdmin, onBack }: EditorProps) {
  const [id, setId] = useState(initialId);
  const [editing, setEditing] = useState(false);
  const [variant, setVariant] = useState<Template>();
  const templates = useTemplates();
  if (templates === undefined) return <div className="flex justify-center py-20"><Spinner className="size-7" /></div>;
  const t = id === "new" ? null : templates.find((x) => x._id === id);
  if (t === undefined || (!isAdmin && !t)) {
    return <EmptyState icon={<X className="size-6" />} title="القالب غير موجود"
      action={<Button onClick={onBack}>العودة إلى القوالب</Button>} />;
  }
  if (isAdmin && !t?.importReview && (!t || t.status === "draft" || t.status === "REJECTED" ||
      (editing && (t.status === "APPROVED" || t.status === "PAUSED")))) {
    return <Editor key={id} t={t} variant={variant} onBack={onBack} onSave={setId} />;
  }
  if (!t) return null;
  return <ReadOnlyTemplate t={t} isAdmin={isAdmin} onBack={onBack} onEdit={() => setEditing(true)}
    onVariant={() => { setVariant(t); setId("new"); }} />;
}

function Header({ title, onDelete, action, onBack }: { onBack: () => void; title: string; onDelete?: () => void; action?: ReactNode }) {
  return (
    <header className="flex items-center gap-3 pt-6 pb-4 lg:pt-8 lg:pb-6">
      <button type="button"
        onClick={onBack}
        className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-pine hover:bg-pine-soft"
        aria-label="العودة إلى القوالب"
      >
        <ArrowRight className="size-5" />
      </button>
      <h1 className="page-title min-w-0 flex-1">{title}</h1>
      {onDelete && (
        <IconButton label="حذف القالب" tone="danger" onClick={onDelete}>
          <Trash2 className="size-5" />
        </IconButton>
      )}
      {action}
    </header>
  );
}

function StatusBlock({ t, isAdmin }: { t: Template; isAdmin: boolean }) {
  const { acknowledgeContentChange, refresh } = useTemplateActions();
  const { act, busy } = useRun();
  const [confirmButtons, setConfirmButtons] = useState(false);
  const bp = t.buttonsPending;
  return (
    <div className="mb-4 space-y-2">
      <TemplateMeta t={t} />
      {t.importReview && isAdmin && <p className="hint">راجع القالب المستورد. سيُستبدل المتغيّر الأول باسم المستلم.</p>}
      {bp && bp.reason !== "verify" && (
        <div role="alert" className="rounded-lg border border-no/30 bg-no-soft px-3 py-2.5 text-[14px] leading-6 text-no">
          <p className="text-balance font-semibold">أكّد وظيفة كل زر قبل الإرسال</p>
          {bp.reason === "unreadable" ? (
            <p className="mt-1 text-ink-2">
              تعذّرت قراءة الأزرار الجديدة من واتساب. حدّث حالة القوالب أولًا، ثم أكّد وظيفة كل زر.
            </p>
          ) : (
            <p className="mt-1 text-ink-2">الأزرار الآن: {(bp.labels ?? []).map((x) => `«${x}»`).join("، ")}.</p>
          )}
          {isAdmin &&
            (bp.reason === "unreadable" ? (
              <Button size="sm" variant="secondary" className="mt-2" busy={busy === "refresh"} onClick={() => act("refresh", refresh, "حُدّثت حالات القوالب")}>
                تحديث الحالات
              </Button>
            ) : (
              <Button size="sm" className="mt-2" onClick={() => setConfirmButtons(true)}>
                تأكيد وظيفة الأزرار
              </Button>
            ))}
        </div>
      )}
      {bp && bp.reason === "changed" && (
        <ButtonsSheet key={t.contentRevision} t={t} open={confirmButtons} onClose={() => setConfirmButtons(false)} />
      )}
      {t.sendBlocked?.reason === "verifying" && (
        <BlockedLine t={t} className="rounded-lg bg-warn-soft px-3 py-2.5" />
      )}
      {t.contentChangePending && !bp && (
        <div className="rounded-lg bg-info-soft px-3 py-2.5 text-[14px] leading-6 text-info">
          <p>{t.importReview ? "أكّد النص المستورد من مدير واتساب قبل استخدامه." : "اعتمدت واتساب نصًا يختلف قليلًا عمّا كُتب هنا، فصار نصها هو المعروض والمُرسل."}</p>
          {isAdmin && (
            <Button
              size="sm"
              variant="secondary"
              className="mt-2"
              busy={busy === "ack"}
              onClick={() => act("ack", () => acknowledgeContentChange(t._id, t.contentRevision ?? 0), "تم")}
            >
              {t.importReview ? "تأكيد القالب" : "علمت بذلك"}
            </Button>
          )}
        </div>
      )}
      {t.status === "REJECTED" && t.rejectedReason && (
        <ErrorNote
          arabic={`رفضته واتساب: ${rejectReasonArabic(t.rejectedReason)}. عدّل النص ثم أرسله من جديد.`}
          raw={t.rejectedReason}
        />
      )}
      <CategoryChangeNote t={t} />
    </div>
  );
}

/** Each new button label needs an explicit action; nothing is preselected and Save waits for all of them. */
function ButtonsSheet({ t, open, onClose }: { t: Template; open: boolean; onClose: () => void }) {
  const { acknowledgeContentChange } = useTemplateActions();
  const { run, busy } = useRun();
  const labels = t.buttonsPending?.labels ?? [];
  const kinds = labels.map((_, i) => t.buttonsPending?.buttons?.[i]?.type ?? "QUICK_REPLY");
  // only a quick reply can record an answer: every other kind is "none" without asking
  const [actions, setActions] = useState<Array<ButtonAction | null>>(() => kinds.map((k) => (k === "QUICK_REPLY" ? null : "none")));
  const complete = actions.length === labels.length && actions.every((a) => a !== null);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="وظيفة كل زر"
      footer={
        <div className="flex gap-2">
          <Button
            className="flex-1"
            disabled={!complete}
            busy={busy === "buttons"}
            onClick={() =>
              run(
                "buttons",
                () =>
                  acknowledgeContentChange(
                    t._id,
                    t.contentRevision ?? 0,
                    labels.map((text, i) => ({ text, action: actions[i]! })),
                  ),
                "حُفظت وظائف الأزرار، ويمكن الإرسال بالقالب",
              )
                .then(onClose)
                .catch(() => {})
            }
          >
            حفظ
          </Button>
          <Button variant="secondary" onClick={onClose}>
            إلغاء
          </Button>
        </div>
      }
    >
      <p className="mb-4 text-[14px] leading-6 text-ink-2">
        حدّد معرّفًا لكل زر يصل إلى التطبيق عند الضغط عليه، أو اختر المعرّف التلقائي.
      </p>
      <div className="space-y-4">
        {labels.map((label, i) =>
          kinds[i] !== "QUICK_REPLY" ? (
            <div key={i} className="rounded-xl border border-line p-3 text-[14px]">
              <p className="font-semibold">
                {BUTTON_TYPE_LABEL[kinds[i]]}: «{label || COPY_CODE_LABEL}»
              </p>
              {t.buttonsPending?.buttons?.[i] && buttonTarget(t.buttonsPending.buttons[i]) && (
                <p className="mt-0.5 truncate text-muted" dir="ltr">
                  {buttonTarget(t.buttonsPending.buttons[i])}
                </p>
              )}
              <p className="mt-1 text-ink-2">لا يسجّل ردًا.</p>
            </div>
          ) : (
          <fieldset key={i} className="rounded-xl border border-line p-3">
            <legend className="px-1 text-[15px] font-semibold">«{label}»</legend>
            <Field label="معرّف الرد">
              {(id) => <input id={id} className="field" dir="ltr" maxLength={128}
                placeholder={`BUTTON_${i}`} value={actions[i] === "none" ? "" : actions[i] ?? ""}
                onChange={({ target: { value } }) => setActions(xs => xs.map((x, j) => j === i ? value || null : x))} />}
            </Field>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={actions[i] === "none"}
                onChange={({ target: { checked } }) => setActions(xs => xs.map((x, j) => j === i ? checked ? "none" : null : x))} />
              استخدام المعرّف التلقائي <bdi>BUTTON_{i}</bdi>
            </label>
          </fieldset>
          ),
        )}
      </div>
    </Sheet>
  );
}

function DeleteSheet({ t, open, onClose, onBack }: { onBack: () => void; t: Template; open: boolean; onClose: () => void }) {
  const { remove } = useTemplateActions();
  const { run } = useRun();
  return (
    <ConfirmSheet
      open={open}
      onClose={onClose}
      title="حذف القالب؟"
      danger
      confirmLabel="حذف القالب"
      text={t.status === "draft" ? "تُحذف المسودة من التطبيق." : "يُحذف القالب من التطبيق فقط. الحملات السابقة تبقى كما هي."}
      onConfirm={async () => {
        await run("delete", () => remove(t._id), "حُذف القالب");
        onBack();
      }}
    />
  );
}

/* ---------------- Read-only (submitted, approved, or a member viewing) ---------------- */

function ReadOnlyTemplate({ t, isAdmin, onBack, onEdit, onVariant }: {
  t: Template; isAdmin: boolean; onBack: () => void; onEdit: () => void; onVariant: () => void;
}) {
  const [askDelete, setAskDelete] = useState(false);
  return (
    <>
      <Header onBack={onBack} title={templateTitle(t)} onDelete={isAdmin ? () => setAskDelete(true) : undefined} />
      <StatusBlock t={t} isAdmin={isAdmin} />

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
        <div className="space-y-4">
          {isAdmin ? (
            <div className="flex flex-wrap items-center gap-3 text-sm font-semibold text-pine">
              {!t.importReview && (t.status === "APPROVED" || t.status === "PAUSED") && (
                <button type="button" onClick={onEdit} className="rounded-full bg-pine-soft px-4 py-3">تعديل القالب</button>
              )}
              <button type="button" onClick={onVariant} className="py-3 underline underline-offset-4">إضافة نسخة {t.language === "ar" ? "إنجليزية" : "عربية"}</button>
            </div>
          ) : (
            <p className="flex items-start gap-2 text-[14px] leading-6 text-muted">
              <Lock className="mt-1 size-4 shrink-0" aria-hidden />للعرض فقط. تعديل القوالب للمشرف.
            </p>
          )}
          {t.header && (
            <section>
              <h2 className="section-title mb-2">أعلى الرسالة</h2>
              <HeaderSummary header={t.header} />
            </section>
          )}
          <section>
            <h2 className="section-title mb-2">نص الرسالة</h2>
            <div className="text-[16px] leading-8 text-ink [overflow-wrap:anywhere]">
              <MessageText body={toEditor(t.bodyText)} />
            </div>
          </section>
          {t.footer && (
            <section>
              <h2 className="section-title mb-2">التذييل</h2>
              <p className="text-[15px] text-ink-2 [overflow-wrap:anywhere]">{t.footer}</p>
            </section>
          )}
          {t.buttons.length > 0 && (
            <section>
              <h2 className="section-title mb-2">الأزرار</h2>
              <ul className="space-y-1.5">
                {t.buttons.map((x, i) => {
                  const kind = buttonKind(x);
                  const Icon = BUTTON_TYPE_ICON[kind];
                  const target = buttonTarget(x);
                  return (
                    <li key={i} className="flex min-w-0 items-center gap-2 text-[15px]">
                      <Icon className="size-4 shrink-0 text-wa-link" aria-hidden />
                      <span className="shrink-0 font-medium">{kind === "COPY_CODE" ? x.text || COPY_CODE_LABEL : x.text}</span>
                      {x.action !== "none" && <span className="text-[13px] text-muted">يسجّل <bdi>{x.action}</bdi></span>}
                      {kind !== "QUICK_REPLY" && <span className="shrink-0 text-[13px] text-muted">{BUTTON_TYPE_LABEL[kind]}</span>}
                      {target && (
                        <span className="min-w-0 truncate text-[13px] text-muted" dir="ltr">
                          {target}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          <dl className="divide-y divide-line border-y border-line text-[14px]">
            <div className="flex justify-between gap-3 py-2.5">
              <dt className="text-muted">مهلة التسليم</dt>
              <dd>{t.ttlSeconds ? windowLabel(t.ttlSeconds) : "افتراضية"}</dd>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <dt className="text-muted">الفئة لدى واتساب</dt>
              <dd>{META_CATEGORY_LABEL[effectiveCategory(t)] ?? effectiveCategory(t)}</dd>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <dt className="text-muted">الاسم التقني</dt>
              <dd className="min-w-0 truncate text-[13px] text-muted" dir="ltr">
                {t.name}
              </dd>
            </div>
          </dl>
        </div>
        <div className="space-y-2 lg:sticky lg:top-14">
          <p className="section-title">كما يراها المستلم</p>
          <ChatBackdrop>
            <TemplateBubble t={t} name={t.exampleName || "اسم المستلم"} />
          </ChatBackdrop>
        </div>
      </div>
      <DeleteSheet onBack={onBack} t={t} open={askDelete} onClose={() => setAskDelete(false)} />
    </>
  );
}

/* ---------------- Editor (drafts and rejected templates, admin only) ---------------- */

function Editor({ t, variant, onBack, onSave }: {
  t: Template | null; variant?: Template; onBack: () => void; onSave: (id: string) => void;
}) {
  const actions = useTemplateActions();
  const { run, busy } = useRun();
  const [form, setForm] = useState<TemplateInput>(() =>
    t
      ? {
          id: t._id,
          title: t.title ?? "",
          name: t.name,
          language: t.language,
          cards: t.cards,
          ttlSeconds: t.ttlSeconds,
          metaCategory: t.metaCategory,
          bodyText: t.bodyText,
          exampleName: t.exampleName,
          buttons: t.buttons,
          header: t.header,
          footer: t.footer,
        }
      : variant ? {
          ...BLANK, name: variant.name, title: templateTitle(variant), metaCategory: variant.metaCategory,
          language: variant.language === "ar" ? "en" : "ar", exampleName: variant.language === "ar" ? "Ahmed" : BLANK.exampleName,
        } : BLANK,
  );
  // what the header's file looks like (the stored file's link, or the one just picked)
  const [headerUrl, setHeaderUrl] = useState<string | null | undefined>(t?.headerUrl);
  const [cardUrls, setCardUrls] = useState<(string | null)[]>(t?.cardUrls ?? []);
  const published = !!t && (t.status !== "draft" || !!t.editFrom);
  const approved = t?.status === "APPROVED" || t?.editFrom === "APPROVED";
  const carousel = !!form.cards?.length;
  const [touched, setTouched] = useState(false);
  const [ask, setAsk] = useState<null | "submit" | "delete">(null);
  const body = useRef<HTMLTextAreaElement>(null);

  const set = <K extends keyof TemplateInput>(k: K, v: TemplateInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const nameOk = !form.name || NAME_RE.test(form.name);
  const titleErr = touched && !form.title?.trim() ? "اكتب عنوانًا يميّز القالب، مثل «تحديث الطلب»." : null;
  const bodyErr = touched && !form.bodyText.trim() ? "اكتب نص الرسالة." : null;
  const btnErr =
    touched && form.buttons.some((x) => buttonKind(x) !== "COPY_CODE" && !x.text.trim()) ? "اكتب نص كل زر أو احذفه." : null;
  const nameErr = touched && !nameOk ? "حروف إنجليزية صغيرة وأرقام و _ فقط." : null;
  // the server's own rules (header, footer, every button kind): shown before anything is sent
  const problems = validateTemplate({ ...form, name: form.name || "draft", language: form.language ?? "ar" }).filter((p) => !p.startsWith("اسم القالب"));
  const valid = !!form.title?.trim() && !!form.bodyText.trim() && nameOk && problems.length === 0;

  const insertField = (token: string) => {
    const el = body.current;
    // the cursor positions are in the editor's text (with the readable token)
    const v = toEditor(form.bodyText);
    const start = el?.selectionStart ?? v.length;
    const end = el?.selectionEnd ?? v.length;
    set("bodyText", fromEditor(v.slice(0, start) + token + v.slice(end)));
    requestAnimationFrame(() => {
      el?.focus();
      const pos = start + token.length;
      el?.setSelectionRange(pos, pos);
    });
  };

  const save = async (): Promise<string | null> => {
    setTouched(true);
    if (!valid) return null;
    const input: TemplateInput = {
      ...form,
      title: form.title?.trim(),
      name: form.name || autoName(),
      buttons: form.buttons.map((x) => ({ ...x, text: x.text.trim() })),
      footer: form.footer?.trim() || undefined,
    };
    try {
      const id = await run("save", () => actions.save(input), "حُفظت المسودة");
      setForm((f) => ({ ...f, name: input.name, id }));
      if (!t) onSave(id);
      return id;
    } catch {
      return null;
    }
  };

  const preview = (
    <ChatBackdrop>
      <TemplateBubble t={{ ...form, headerUrl, cardUrls }} name={form.exampleName || "اسم المستلم"} />
    </ChatBackdrop>
  );

  return (
    <>
      <Header
        onBack={onBack}
        title={t ? templateTitle({ ...t, title: form.title || t.title }) : "قالب جديد"}
        onDelete={t ? () => setAsk("delete") : undefined}
        action={
          <Button size="sm" variant="secondary" className="lg:hidden" busy={busy === "save"} onClick={save}>
            حفظ المسودة
          </Button>
        }
      />
      {t && <StatusBlock t={t} isAdmin />}
      {published && (
        <p className="mb-4 rounded-xl bg-warn-soft px-4 py-3 text-sm leading-6 text-warn">
          حفظ المسودة يوقف الإرسال بالقالب إلى أن يعتمد واتساب التعديل وتراجعه للحملات القائمة.
          {approved && " يُسمح بتعديل واحد كل 24 ساعة وبحد أقصى 10 تعديلات خلال 30 يومًا."}
        </p>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
        <div className="space-y-4">
          <Panel className="space-y-4 p-4">
            <Field label="العنوان" error={titleErr} hint="للتطبيق فقط، لا يراه المستلم.">
              {(id) => (
                <input
                  id={id}
                  className="field"
                  placeholder="مثل: تحديث الطلب"
                  value={form.title ?? ""}
                  onChange={(e) => set("title", e.target.value)}
                  autoComplete="off"
                />
              )}
            </Field>
            <Field label="لغة الرسالة" hint={variant ? "تُحفظ الترجمة بنفس الاسم التقني وتُراجع بشكل مستقل." : "يمكن تقديم نسختين بالاسم التقني نفسه بلغتين مختلفتين."}>
              {(id) => <select id={id} className="field" value={form.language} disabled={published} onChange={(e) => set("language", e.target.value)}>
                {Object.entries(TEMPLATE_LANGUAGES).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>}
            </Field>
          </Panel>

          {!carousel && <HeaderEditor
            header={form.header}
            headerUrl={headerUrl}
            onChange={(h, url) => {
              set("header", h);
              if (url !== undefined) setHeaderUrl(url);
            }}
          />}

          <Panel className="space-y-4 p-4">
            <Field label="نص الرسالة" error={bodyErr}>
              {(id) => (
                <>
                  <TokenTextarea
                    id={id}
                    inputRef={body}
                    value={form.bodyText}
                    onChange={(v) => set("bodyText", v)}
                    placeholder="السلام عليكم، يسعدنا إبلاغكم…"
                  />
                  <p className="mt-3 text-[15px] font-medium text-ink-2">إدراج بيانات المستلم</p>
                  <div className="mt-2 grid grid-cols-2 gap-2" role="group" aria-label="إدراج بيانات المستلم">
                    {[{ token: "name", shown: EDIT_TOKEN, label: "اسم المستلم" }, ...FIELD_TOKENS].map(f => (
                      <button type="button" key={f.token} onClick={() => insertField(f.shown)}
                        aria-label={"إدراج " + f.label} className="flex min-h-11 items-center gap-2 rounded-xl bg-sunk px-3 text-start text-[15px] font-medium text-ink first:col-span-2 hover:bg-pine-soft">
                        <Plus className="size-4 shrink-0 text-pine" aria-hidden />{f.label}
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-[15px] leading-6 text-ink-2">نعرض أمثلة هنا. عند الإرسال نستخدم بيانات كل مستلم.</p>
                </>
              )}
            </Field>
            <Field label="اسم للمعاينة" hint="يظهر في المعاينة، ويُرسل إلى واتساب مثالًا عند المراجعة.">
              {(id) => <input id={id} className="field" value={form.exampleName} onChange={(e) => set("exampleName", e.target.value)} />}
            </Field>
          </Panel>

          {!carousel && <FooterField value={form.footer} onChange={(v) => set("footer", v)} />}
          {(carousel || (form.metaCategory === "MARKETING" && !form.header && !form.footer && !form.buttons.length)) && (
            <CardsEditor cards={form.cards ?? []} urls={cardUrls} onChange={(cards, urls) => {
              set("cards", cards.length ? cards : undefined);
              setCardUrls(urls);
            }} />
          )}

          <div className="space-y-2 lg:hidden">
            <p className="section-title px-1">كما يراها المستلم</p>
            {preview}
          </div>

          {!carousel && <ButtonsEditor buttons={form.buttons} category={form.metaCategory} onChange={(v) => set("buttons", v)} error={btnErr} />}

          <Panel className="space-y-4 p-4">
            <div>
              <p className="label">الفئة لدى واتساب</p>
              {approved || carousel ? <p className="text-sm">{META_CATEGORY_LABEL[form.metaCategory]}</p> : <Segmented<MetaCategory>
                label="الفئة لدى واتساب"
                value={form.metaCategory}
                onChange={(v) => setForm((f) => ({ ...f, metaCategory: v, ttlSeconds: undefined }))}
                options={[
                  { value: "MARKETING", label: "تسويقي" },
                  { value: "UTILITY", label: "خدمي" },
                ]}
              />}
              <p className="hint">قد تغيّر واتساب الفئة عند المراجعة، ويتغيّر معها السعر.</p>
            </div>
            <DeliveryWindow key={form.metaCategory} category={form.metaCategory} value={form.ttlSeconds} onChange={v => set("ttlSeconds", v)} />
            <details className="group" open={!!nameErr}>
              <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-[14px] font-medium text-pine underline decoration-dotted underline-offset-4 select-none [&::-webkit-details-marker]:hidden">
                <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
                تفاصيل تقنية
              </summary>
              <div className="pb-3">
                <Field label="الاسم التقني" error={nameErr} hint="يُنشأ تلقائيًا إن تركته فارغًا، ولا يتغيّر بعد الإرسال.">
                  {(id) => (
                    <input
                      id={id}
                      className="field"
                      dir="ltr"
                      placeholder="order_update"
                      value={form.name}
                      disabled={published}
                      onChange={(e) => set("name", e.target.value.toLowerCase().replace(/\s+/g, "_"))}
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                    />
                  )}
                </Field>
              </div>
            </details>
          </Panel>
        </div>

        <div className="space-y-3 lg:sticky lg:top-14">
          <p className="section-title hidden lg:block">كما يراها المستلم</p>
          <div className="hidden lg:block">{preview}</div>
          {touched && problems.length > 0 && (
            <ul role="alert" className="space-y-1 rounded-lg bg-no-soft px-3 py-2.5 text-[14px] leading-6 text-no">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-col gap-2 pt-1">
            <Button variant="secondary" busy={busy === "save"} onClick={save}>
              حفظ المسودة
            </Button>
            <Button
              icon={<Send className="size-[18px] -scale-x-100" />}
              onClick={() => {
                setTouched(true);
                if (valid) setAsk("submit");
              }}
            >
              إرسال إلى واتساب للمراجعة
            </Button>
          </div>
        </div>
      </div>

      <ConfirmSheet
        open={ask === "submit"}
        onClose={() => setAsk(null)}
        title="إرسال القالب للمراجعة؟"
        confirmLabel="إرسال للمراجعة"
        text={
          <>
            <p>يُحفظ القالب ثم يُرسل إلى واتساب. تستغرق المراجعة عادة من دقائق إلى ساعات، وتظهر النتيجة هنا.</p>
            <p className="mt-2">يُوقف التعديل أثناء المراجعة.</p>
          </>
        }
        onConfirm={async () => {
          const id = await save();
          if (!id) throw new Error("not saved");
          await run("submit", () => actions.submit(id), "أُرسل القالب للمراجعة");
        }}
      />
      {t && <DeleteSheet onBack={onBack} t={t} open={ask === "delete"} onClose={() => setAsk(null)} />}
    </>
  );
}

/**
 * A textarea that highlights every contact-name variable in place and grows with its text.
 * A mirror layer behind the transparent textarea draws the highlight with the same metrics.
 */
function TokenTextarea({
  id,
  inputRef,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const mirror = useRef<HTMLDivElement>(null);
  const shown = toEditor(value);
  useAutoGrow(inputRef, shown, 520);
  const tokens = [EDIT_TOKEN, ...FIELD_TOKENS.map(f => f.shown)];
  const parts = shown.split(new RegExp("(" + tokens.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")", "g"));
  return (
    <div className="relative rounded-xl bg-surface">
      <div
        ref={mirror}
        aria-hidden
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl border border-transparent px-3.5 py-3 text-[17px] leading-9 [word-spacing:0.12em] whitespace-pre-wrap text-transparent [overflow-wrap:break-word]"
      >
        {parts.map((p, i) => (
          i % 2 ? <mark key={i} className="rounded-sm bg-pine/15 text-transparent shadow-[inset_0_-2px_0_var(--color-pine)]">{p}</mark> : <span key={i}>{p}</span>
        ))}
        {"\n"}
      </div>
      <textarea
        id={id}
        ref={inputRef}
        rows={4}
        className="field relative min-h-32 resize-none !bg-transparent !text-[17px] !leading-9 [word-spacing:0.12em] [overflow-wrap:break-word]"
        value={shown}
        onChange={(e) => onChange(fromEditor(e.target.value))}
        onScroll={(e) => {
          if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop;
        }}
        placeholder={placeholder}
      />
    </div>
  );
}


function windowLabel(seconds: number) {
  if (seconds % 86400 === 0) return seconds === 86400 ? "يوم واحد" : seconds / 86400 + (seconds <= 864000 ? " أيام" : " يومًا");
  if (seconds % 3600 === 0) return seconds === 3600 ? "ساعة واحدة" : seconds / 3600 + (seconds < 39600 ? " ساعات" : " ساعة");
  if (seconds % 60 === 0) return seconds / 60 + " دقيقة";
  return seconds + " ثانية";
}

function DeliveryWindow({ category, value, onChange }: { category: MetaCategory; value?: number; onChange(seconds?: number): void }) {
  const marketing = category === "MARKETING";
  const choices = marketing ? [43200, 86400, 259200, 604800, 2592000] : [30, 900, 3600, 21600, 43200];
  const [custom, setCustom] = useState(value !== undefined && !choices.includes(value));
  return (
    <>
      <Field label="مهلة تسليم واتساب" hint="بعد هذه المهلة يتوقف واتساب عن محاولة توصيل الرسالة.">
        {id => <select id={id} className="field" value={custom ? "custom" : value ?? ""} onChange={e => {
          const raw = e.target.value;
          setCustom(raw === "custom");
          onChange(raw === "custom" ? (value ?? choices[0]) : raw ? Number(raw) : undefined);
        }}>
          <option value="">مهلة واتساب الافتراضية</option>
          {choices.map(n => <option key={n} value={n}>{windowLabel(n)}</option>)}
          <option value="custom">مدة أخرى</option>
        </select>}
      </Field>
      {custom && <Field label="المدة بالثواني" hint={marketing ? "من 12 ساعة إلى 30 يومًا." : "من 30 ثانية إلى 12 ساعة."}>
        {id => <input id={id} className="field" type="number" inputMode="numeric" min={choices[0]} max={choices.at(-1)}
          value={value ?? ""} onChange={e => onChange(e.target.value ? Number(e.target.value) : undefined)} />}
      </Field>}
    </>
  );
}
