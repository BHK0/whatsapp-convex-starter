import { useMemo } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { Template, TemplateButton, TemplateInput } from "../lib/types";

export function useTemplates(): Template[] | undefined {
  const list = useQuery(api.templates.list, {});
  return useMemo(() => list?.map((t) => ({
    ...t,
    quality: t.qualityScore,
    categoryChange: t.pendingCategory
      ? { from: t.effectiveCategory, to: t.pendingCategory, effectiveAt: t.pendingCategoryAt, pending: true }
      : t.previousCategory
        ? { from: t.previousCategory, to: t.effectiveCategory, at: t.categoryChange?.at, pending: false }
        : undefined,
  })), [list]);
}

export function useTemplateActions() {
  const save = useMutation(api.templates.save);
  const remove = useMutation(api.templates.remove);
  const submit = useAction(api.templates.submit);
  const refresh = useAction(api.templates.refresh);
  const publishFlow = useAction(api.templates.publishFlow);
  const importFromManager = useAction(api.templates.importFromManager);
  const acknowledge = useMutation(api.templates.acknowledgeContentChange);
  const uploadUrl = useMutation(api.templates.generateUploadUrl);
  return {
    publishFlow: (name: string, json: string) => publishFlow({ name, json, confirmed: true }),
    importFromManager: () => importFromManager({}),
    save: ({ id, header, cards, ...rest }: TemplateInput) =>
      save({
        ...rest,
        cards: cards?.map(({ storageId, text, button, url }) => ({ storageId: storageId as Id<"_storage">, text, button, url })),
        title: rest.title || undefined,
        id: id as Id<"templates"> | undefined,
        header: header && { ...header, storageId: header.storageId as Id<"_storage"> | undefined },
      }),
    uploadHeaderFile: async (file: File) => {
      const url = await uploadUrl({});
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
      if (!res.ok) throw new Error("تعذّر رفع الملف؛ تحقق من الاتصال وحاول مرة أخرى");
      const { storageId } = (await res.json()) as { storageId: string };
      return { storageId, url: URL.createObjectURL(file) };
    },
    remove: (id: string) => remove({ id: id as Id<"templates"> }),
    submit: (id: string) => submit({ id: id as Id<"templates"> }),
    refresh: () => refresh({}),
    acknowledgeContentChange: (id: string, revision: number, buttons?: TemplateButton[]) =>
      acknowledge({ templateId: id as Id<"templates">, revision, buttons }),
  };
}
