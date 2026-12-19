import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import {
  CampaignScreen, InboxScreen, SendScreen, TemplateEditor, TemplatesScreen, ToastProvider,
  TestModePanel, WhatsAppAccountPanel,
} from "../src";

// Render one of these inside your authenticated Convex provider. The host owns
// navigation, any customer records, and the policy that produced the selection.
type HostProps = {
  page: "inbox" | "templates" | "campaigns" | "settings";
  selected?: Id<"contacts">[];
  openContact: (id: string) => void;
};

export function HostScreens(props: HostProps) {
  const viewer = useQuery(api.settings.get, {});
  if (!viewer) return null;
  return (
    <ToastProvider>
      <section dir="rtl" lang="ar">
        <Screen key={props.page} {...props} isAdmin={viewer.role === "admin"} />
      </section>
    </ToastProvider>
  );
}

function Screen({ page, selected, openContact, isAdmin }: HostProps & { isAdmin: boolean }) {
  const [campaignId, setCampaignId] = useState<string>();
  const [templateId, setTemplateId] = useState<string>();
  if (page === "settings") return (
    <div className="space-y-8">
      <TestModePanel />
      <WhatsAppAccountPanel />
    </div>
  );
  if (page === "inbox") {
    return (
      <div style={{ height: "100dvh" }}>
        <InboxScreen
          renderContactDetails={({ contactId }) => contactId &&
            <button onClick={() => openContact(contactId)}>فتح ملف جهة الاتصال</button>}
        />
      </div>
    );
  }

  if (templateId) return (
    <TemplateEditor id={templateId} isAdmin={isAdmin} onBack={() => setTemplateId(undefined)} />
  );
  if (page === "templates") return <TemplatesScreen isAdmin={isAdmin} />;
  if (campaignId) return (
    <CampaignScreen key={campaignId} id={campaignId} isAdmin={isAdmin}
      onBack={() => setCampaignId(undefined)} onOpenTemplate={setTemplateId} />
  );
  return (
    <SendScreen
      isAdmin={isAdmin}
      initialContactIds={selected}
      onOpenCampaign={setCampaignId}
      onOpenTemplate={id => setTemplateId(id ?? "new")}
    />
  );
}
