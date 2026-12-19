# Customizing a clone

## Choose the parts to keep

| Goal | What to keep or change |
| --- | --- |
| Backend only | Keep `convex/` and the package manifests. Run `npm ci` and `npm run check:backend` to check the backend in isolation. The backend has no imports from React screens. Remove the UI entry, examples, Vite build and UI dependencies when they are no longer used. Keep Vite for the test harness. |
| Chat inside an existing record | Use [ChatView](../src/screens/InboxConversation.tsx) with the results of `api.inbox.conversation` and `api.inbox.overview` as `c` and `viewer`. Supply `onClose` and a container with a definite height. |
| List and chat | Use `InboxScreen` without props for local selection. Pass `conversationId` and `onConversationChange` together for host routing. Use `allowTemplates={false}` to hide manual templates. |
| Templates only | Mount `TemplatesScreen` or use `useTemplates` and `useTemplateActions` for a custom editor. Pass `id="new"` to `TemplateEditor` for a blank draft. |
| Campaigns | Connect `SendScreen.onOpenCampaign` to `CampaignScreen`. Remount the wizard for a new initial selection. Review the personalized preview before starting. |
| Account controls | Mount either [TestModePanel or WhatsAppAccountPanel](../src/screens/Settings.tsx) independently. Members can see the test-mode indicator. Only admins can change the mode, manage additional test numbers and see account events. |
| Remove a screen | Remove its export in [src/index.ts](../src/index.ts) and its references in the example and UI smoke test. Import the remaining screens directly. The backend and browser components are separate. |

The React components expect an authenticated Convex provider and [ToastProvider](../src/components/toast.tsx). Import [index.css](../src/index.css) once for direct screen imports. The main entry already imports it. The Tailwind stylesheet includes global base styles. Merge those with the host's base styles when embedding the screens. Set the document direction to RTL for Arabic dialogs and use `data-theme="dark"` on the document element for dark mode. [vite.config.ts](../vite.config.ts) shows the voice decoder and Tailwind setup.

## Integrate the backend

For an existing Convex application, merge the tables and indexes in [schema.ts](../convex/schema.ts), register both WhatsApp routes on the host's existing HTTP router, and add the relevant [cron jobs](../convex/crons.ts). Resolve any shared table names before deployment. Keep the host's authentication and generated bindings. Regenerate the bindings in that host after changing its modules. The checked-in `convex/_generated` files let this repository compile offline.

[Access checks](../convex/lib/access.ts) expect the host identity to supply a verified email. Admins manage contacts, campaigns, templates and settings. Members can read staff data and reply in the inbox. Missing or unverified identities have no access. If you replace the identity key, also update `grantForEmail` and the stored actor used to recheck permissions before dispatch. The UI's `isAdmin` prop only controls presentation.

The module assumes one trusted team sharing chat history, one WhatsApp Business account and one sending number per backend. If the host has separate customer workspaces, scope every query, mutation, job, storage lookup, credential and webhook to the workspace before sharing a backend. Enforce access to uploaded storage IDs before reusing these handlers with unrelated private files.

### Server configuration

[.env.example](../.env.example) lists the keys with empty values. Configure them on the future backend. Never put these values in browser environment variables.

| Key | Purpose |
| --- | --- |
| `WHATSAPP_ADMINS`, `WHATSAPP_MEMBERS` | Comma-separated verified emails for the supplied adapter. Both lists default to empty. |
| `WHATSAPP_ACCESS_TOKEN` | Server token used for Graph operations. |
| `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_PHONE_NUMBER_ID` | The account and sending number IDs accepted by the webhook parser. |
| `WHATSAPP_APP_ID` | App ID used for media header uploads. The helper can also discover it from Graph. |
| `META_APP_SECRET` | Validates the raw webhook signature. |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Secret chosen for the webhook verification handshake. |
| `WHATSAPP_TEST_RECIPIENT` | Required primary test phone, including country code. Missing or invalid values block sends even in live mode. |
| `WHATSAPP_MARKETING_API` | Leave blank to send through Cloud API. Set to `enabled` for an onboarded account using Marketing Messages. A marketing template with a delivery TTL is blocked without this transport. |

Use the host's Convex **site** URL followed by `/whatsapp/webhook` for both the verification GET and signed POST. Subscribe the connected account to the fields you need, including `messages`, `user_preferences`, template events, and applicable account and phone changes. The complete field handling is in [webhookParse.ts](../convex/lib/webhookParse.ts). The code uses the Graph version declared in [graph.ts](../convex/whatsapp/graph.ts). Review the version, subscriptions, permissions and template availability for each new account.

### From a contact to a campaign

This example uses an authenticated Convex client. The phone is fictional. Use the configured test recipient for a real test.

```ts
const contactId = await client.mutation(api.contacts.upsert, {
  name: "Mina",
  phone: "+1 202 555 0123",
  fields: { reference: "A-12", date: "Thursday", linkCode: "a12" },
  isTest: true,
});
const conversationId = await client.mutation(api.contacts.open, { contactId });
```

Opening a conversation never creates an inbound service window. Use an approved template to start a conversation. A contact marked `isTest` is excluded from live campaigns. Test mode uses the configured phone allowlist. The test panel manages the allowlist only. Add a matching contact for each number to include it in a test campaign. A single `api.campaigns.testSend` can instead use the primary test number and a `sampleName`.

For a live selection, resolve your own filters to contact IDs. Use the same arguments for preview and start, including the start and expiry timestamps in UTC milliseconds if present. The host should show the preview and collect confirmation in separate user actions.

```ts
const plan = {
  templateId,
  audience: { kind: "selected" as const, contactIds },
};
const preview = await client.query(api.campaigns.preview, plan);
// In the confirmation handler, after showing preview.samples and exclusions
await client.mutation(api.campaigns.start, {
  ...plan,
  previewToken: preview.previewToken,
});
```

The server rejects stale previews and rechecks recipients before dispatch. The default duplicate rule reserves the same template for a phone across campaigns. Change [eligibility.ts](../convex/lib/eligibility.ts) if a new use case needs a repeat interval. Keep the attempt and uncertain-send checks. To change test mode use `api.settings.setTestMode`. Disabling it requires an administrator and the exact `TEST_MODE_OFF_PHRASE` from [settings.ts](../convex/settings.ts). Live and test campaigns keep their original mode.

## Add fields, replies and actions

- `{{1}}` is the greeting name, falling back to the contact name. Register new named placeholders alongside `{{reference}}` and `{{date}}` in [templates.ts](../convex/lib/templates.ts). The editor and payload builder use the same definitions. The first appearance determines each positional parameter sent to Meta. A URL's trailing `{{1}}` uses `fields.linkCode`. Use non-sensitive sample data for review.
- Use stable quick-reply action IDs such as `request.details`. The incoming payload is available as `message.buttonPayload`. [onInbound](../convex/lib/hooks.ts) runs once per stored inbound WhatsApp ID in the ingestion transaction. Add application writes there or schedule an internal action. The optional `responses` map provides rate-limited automatic text replies through the same sender.
- Supply your own Flow JSON or an existing published Flow ID. Publication requires explicit confirmation. A matching published name reuses the existing Flow, so give different versions unique names. Treat `flowAnswers` as untrusted JSON. A `flowSource` identifies an outbound Flow matched by address, token and available reply context.
- Keep all outbound messages on [the shared send path](../convex/whatsapp/send.ts). It distinguishes API acceptance and quality holds from delivery. An uncertain outcome can mean a message reached Meta. Never automatically resend it. Marketing opt-outs apply to both transports. Implement your own affirmative consent policy in addition to those opt-outs.

## Operations and retention

Use `api.settings.account`, `accountEvents` and `webhookFailures` to inspect account health and delivery issues. Signed payloads that fail ingestion are stored for the internal `whatsapp/webhook:reprocessFailure` mutation. These records may contain personal data. Define retention for messages, raw webhook failures, audit logs and media in the host. Removing a draft or chat leaves potentially shared files in storage.

The inbox list is paginated. Chat search filters loaded pages, and the thread view loads the latest 200 messages. Campaign planning, contact selection and recipient lists assume modest volumes. Add pagination and staged recipient creation before using large lists. For changes to behavior, start with the [offline tests](../convex/tests) and run `npm run check`.

## Module reference

| Area | Included | Start here |
| --- | --- | --- |
| Inbox | Conversation pagination, search, unread counts, quotes, reactions, files, voice recording and playback, stickers, contact cards, locations, interactive replies, optional read and typing signals, blocking and delivery timelines | [InboxScreen](../src/screens/Inbox.tsx) · [ChatView](../src/screens/InboxConversation.tsx) · [inbox functions](../convex/inbox.ts) |
| Templates | Create, validate, preview, submit, edit, import and review marketing and utility templates. Text, media and location headers, footers, custom fields, buttons, carousels, Flows, expiry and quality updates | [editor](../src/screens/TemplateEditor.tsx) · [template functions](../convex/templates.ts) |
| Campaigns | Test sends, all or selected contacts, failed audiences, personalized previews, scheduling, expiry, pause, cancel, retry and uncertain-send review | [send wizard](../src/screens/Send.tsx) · [workers](../convex/campaigns.ts) |
| Reports | Campaign progress, per-message events, template spend and engagement by product, benchmarks and comparisons when data is available | [report](../src/screens/CampaignReport.tsx) · [metrics](../convex/lib/templateMetrics.ts) |
| Webhooks | Verification, signatures, account and phone filtering, inbound media, duplicate suppression, status ordering, recovery, hidden identifiers, marketing preferences and template changes | [HTTP routes](../convex/http.ts) · [ingestion](../convex/whatsapp/webhook.ts) |
| Account | Test-mode switch, test-number list, display name and number quality, account events and alerts | [optional settings panels](../src/screens/Settings.tsx) · [settings functions](../convex/settings.ts) |
| Dispatch | Shared send checks, Cloud API, optional Marketing Messages API, opt-outs, service windows, attempt tracking and delivery reconciliation | [sender](../convex/whatsapp/send.ts) · [delivery](../convex/lib/delivery.ts) |
