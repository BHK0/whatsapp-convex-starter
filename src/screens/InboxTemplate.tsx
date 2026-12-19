import { useState } from "react";
import { useAction, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { personalize } from "../../convex/lib/templates";
import { Button, ConfirmSheet, Sheet, Spinner } from "../components/ui";
import { BodyWithName, ChatBackdrop, TemplateBubble } from "../components/WaBubble";
import { sendProblem, useToast } from "../components/toast";
import { templateBlocked, templateBlockedReason, templateTitle } from "../lib/labels";
import { cx } from "../lib/format";

type DuplicateReason = "sent" | "pending" | "uncertain";
/** The server refuses a template already sent (or queued, or maybe sent) to this number; data carries the reason. */
function duplicateReason(e: unknown): DuplicateReason | null {
  if (e instanceof ConvexError && e.data && typeof e.data === "object" && (e.data as { code?: string }).code === "duplicate") {
    const r = (e.data as { reason?: string }).reason;
    return r === "pending" || r === "uncertain" ? r : "sent";
  }
  return null;
}
const DUPLICATE_TEXT: Record<DuplicateReason, string> = {
  sent: "سبق إرسال هذا القالب إلى هذا الرقم.",
  pending: "هذا القالب في قائمة الإرسال لهذا الرقم، ولم يُرسل بعد.",
  uncertain: "أُرسل هذا القالب سابقًا ولم تُعرف نتيجته؛ ربما وصل.",
};

export function SendTemplateSheet({ onClose, conversationId, name: title }: { onClose: () => void; conversationId: Id<"conversations">; name: string }) {
  const templates = useQuery(api.templates.list, {});
  const sendTemplate = useAction(api.inbox.sendTemplate);
  const toast = useToast();
  const [sending, setSending] = useState(false);
  const [duplicate, setDuplicate] = useState<DuplicateReason | null>(null);
  const approved = templates?.filter((t) => t.status === "APPROVED");
  const [sel, setSel] = useState<string | null>(null);
  const tpl = approved?.find((t) => t._id === sel);
  const contact = useQuery(api.inbox.templateContext, { conversationId });
  const name = contact?.greetingName?.trim() || contact?.name || (tpl?.language.startsWith("en") ? "Customer" : "عميلنا الكريم");
  const preview = tpl && personalize(tpl, name, contact);
  const unavailable = contact === undefined || !tpl || !!templateBlockedReason(tpl) || !!preview?.missing.length;

  const doSend = async (confirmDuplicate: boolean) => {
    if (!tpl || unavailable) return;
    setSending(true);
    try {
      const r = await sendTemplate({ conversationId, templateId: tpl._id, confirmDuplicate });
      // the new bubble in the chat is the confirmation; only a problem needs words
      const problem = sendProblem(r);
      if (problem) toast.error(new ConvexError(problem));
      setDuplicate(null);
      onClose();
    } catch (e) {
      const reason = confirmDuplicate ? null : duplicateReason(e);
      if (reason) setDuplicate(reason);
      else toast.error(e);
      if (confirmDuplicate) throw e;
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <Sheet
        open={!duplicate}
        onClose={onClose}
        title="إرسال قالب"
        footer={
          <Button className="w-full" disabled={unavailable} busy={sending} onClick={() => void doSend(false)}>
            إرسال إلى {title}
          </Button>
        }
      >
        {approved === undefined ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : approved.length === 0 ? (
          <p className="py-6 text-center text-[15px] text-muted">لا يوجد قالب معتمد بعد.</p>
        ) : (
          <div className="space-y-3">
            <div role="radiogroup" aria-label="القالب" className="space-y-2">
              {approved.map((t) => {
                const blocked = templateBlockedReason(t);
                return (
                  <button
                    key={t._id}
                    type="button"
                    role="radio"
                    aria-checked={sel === t._id}
                    disabled={!!blocked}
                    onClick={() => setSel(t._id)}
                    className={cx(
                      "w-full rounded-xl border px-3.5 py-3 text-start",
                      blocked ? "cursor-not-allowed border-line bg-sunk/50" : sel === t._id ? "border-pine bg-pine-soft/50" : "border-line",
                    )}
                  >
                    <span className="block text-[15px] font-semibold">{templateTitle(t)} · <bdi>{t.language === "ar" ? "العربية" : t.language === "en" ? "English" : t.language}</bdi></span>
                    <span className="mt-0.5 line-clamp-2 block text-[13px] leading-6 text-muted">
                      <BodyWithName body={t.bodyText} />
                    </span>
                    {blocked && (
                      <span className={cx("mt-1 block text-[13px] leading-5 font-medium", templateBlocked(t)?.tone === "warn" ? "text-warn" : "text-no")}>
                        غير متاح الآن: {blocked}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {tpl && contact !== undefined && preview && (
              <>
                {!!preview.missing.length && <p role="alert" className="text-sm text-no">أكمل بيانات جهة الاتصال قبل الإرسال — {preview.missing.join("، ")}</p>}
                <ChatBackdrop>
                  <TemplateBubble t={tpl} name={name} body={preview.body} />
                </ChatBackdrop>
                {preview.urls.map((url, i) => <p key={i} dir="ltr" className="text-sm break-all text-pine">{url}</p>)}
              </>
            )}
          </div>
        )}
      </Sheet>
      {duplicate && (
        <ConfirmSheet
          open
          onClose={() => setDuplicate(null)}
          title="إرسال القالب مرة أخرى؟"
          confirmLabel="نعم، أرسله مرة أخرى"
          text={`${DUPLICATE_TEXT[duplicate]} هل تريد إرساله مرة أخرى؟`}
          onConfirm={() => doSend(true)}
        />
      )}
    </>
  );
}
