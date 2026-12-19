import { useState } from "react";
import { ChevronLeft, Download, FileText, Plus, RefreshCw } from "lucide-react";
import { Button, EmptyState, ListSkeleton, PageHeader } from "../components/ui";
import { useRun, useToast } from "../components/toast";
import { toEditor } from "./TemplateParts";
import { BodyWithName } from "../components/WaBubble";
import { formatAgo } from "../lib/format";
import { templateTitle } from "../lib/labels";
import { useTemplateActions, useTemplates } from "./TemplateData";
import { BlockedLine, CategoryChangeNote, TemplateMeta, rejectReasonArabic } from "./TemplateMeta";
import { TemplateEditor } from "./TemplateEditor";

export * from "./TemplateMeta";
export { useTemplates } from "./TemplateData";

/** Supply onOpenTemplate to handle navigation yourself. "new" opens a blank draft. */
export function TemplatesScreen({ isAdmin, onOpenTemplate }: { isAdmin: boolean; onOpenTemplate?: (id: string) => void }) {
  const [selection, setSelection] = useState<string>();
  if (selection) return <TemplateEditor isAdmin={isAdmin} id={selection} onBack={() => setSelection(undefined)} />;
  return <TemplateList isAdmin={isAdmin} onOpen={onOpenTemplate ?? setSelection} />;
}

function TemplateList({ isAdmin, onOpen }: { isAdmin: boolean; onOpen: (id: string) => void }) {
  const templates = useTemplates();
  const { refresh, importFromManager } = useTemplateActions();
  const toast = useToast();
  const { act, busy } = useRun();
  const lastSync = templates?.reduce((m, t) => Math.max(m, t.lastSyncedAt ?? 0), 0);

  return (
    <>
      <PageHeader
        title="القوالب"
        sub={lastSync ? `حُدّثت الحالات ${formatAgo(lastSync)}` : "رسائل تعتمدها واتساب قبل الإرسال"}
        actions={
          isAdmin && (
            <>
              <Button variant="secondary" size="sm" icon={<Download className="size-[18px]" />} aria-label="استيراد من مدير واتساب"
                busy={busy === "import"} onClick={() => act("import", async () => {
                  const result = await importFromManager();
                  toast.ok(`استُورد ${result.imported} للمراجعة. تم تجاوز ${result.skipped} من القوالب الموجودة أو غير المتوافقة.`);
                })}>
                <span className="hidden sm:inline">استيراد من واتساب</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                busy={busy === "refresh"}
                icon={<RefreshCw className="size-[18px]" />}
                onClick={() => act("refresh", refresh, "حُدّثت حالات القوالب")}
                aria-label="تحديث الحالات"
              >
                <span className="hidden sm:inline">تحديث الحالات</span>
              </Button>
              <button type="button"
                onClick={() => onOpen("new")}
                className="inline-flex min-h-11 items-center gap-2 rounded-full bg-pine px-4 text-sm font-medium text-on-pine hover:bg-pine-deep"
              >
                <Plus className="size-5" aria-hidden />
                قالب جديد
              </button>
            </>
          )
        }
      />
      {templates === undefined ? (
        <ListSkeleton rows={4} />
      ) : templates.length === 0 ? (
        <EmptyState
          icon={<FileText className="size-6" />}
          title="لا توجد قوالب"
          text="القالب نص تعتمده واتساب قبل أن تُرسل به الرسائل."
          action={
            isAdmin && (
              <button type="button" onClick={() => onOpen("new")} className="inline-flex min-h-12 items-center rounded-full bg-pine px-5 font-medium text-on-pine">
                إنشاء قالب
              </button>
            )
          }
        />
      ) : (
        <ul className="workspace-list">
          {templates.map((t) => (
            <li key={t._id}>
              <button type="button" onClick={() => onOpen(t._id)} className="flex w-full text-start items-start gap-3 px-3 py-4 hover:bg-paper sm:px-4">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-pine-soft text-pine" aria-hidden>
                  <FileText className="size-5" />
                </span>
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <p className="text-base leading-6 font-semibold [overflow-wrap:anywhere]">{templateTitle(t)}</p>
                    <TemplateMeta t={t} />
                  </div>
                  <p className="line-clamp-2 text-sm leading-6 text-muted [overflow-wrap:anywhere]">
                    <BodyWithName body={toEditor(t.bodyText)} />
                  </p>
                  {t.status === "REJECTED" && t.rejectedReason && (
                    <p className="text-[13px] leading-5 text-no">سبب الرفض: {rejectReasonArabic(t.rejectedReason)}</p>
                  )}
                  <BlockedLine t={t} />
                  <CategoryChangeNote t={t} />
                </div>
                <ChevronLeft className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
