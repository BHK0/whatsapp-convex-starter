# WhatsApp Business starter for Convex

Use this repository as a template for a new application or copy the pieces into an existing one. It contains a Convex backend and optional Arabic, right-to-left React screens. It has no deployment, credentials, sign-in UI, router, customer data or application entry point.

## First steps

1. Choose **Use this template** on GitHub, or clone the repository into a new directory. If you clone, point the new copy's Git remote at its own repository before pushing changes.
2. Run `npm ci` followed by `npm run check` with Node 22.14 or compatible. The checks use a simulated Convex database, fake identities and mocked WhatsApp requests. They type-check the host example and build and smoke-test the UI library. No project configuration is needed.
3. Decide which screens to keep. [HostScreens.tsx](examples/HostScreens.tsx) shows how to connect them inside the future application's authenticated Convex provider. For a backend-only copy, use `npm run check:backend`.
4. Read the [customization guide](docs/customize.md) before connecting a real account. Configure credentials in the future application's Convex environment only. The starter itself can stay offline.

## What you can reuse

| Area | Included | Start here |
| --- | --- | --- |
| Inbox | Conversation pagination, search, unread counts, quotes, reactions, files, voice recording and playback, stickers, contact cards, locations, interactive replies, optional read and typing signals, blocking and delivery timelines | [InboxScreen](src/screens/Inbox.tsx) · [ChatView](src/screens/InboxConversation.tsx) · [inbox functions](convex/inbox.ts) |
| Templates | Create, validate, preview, submit, edit, import and review marketing and utility templates. Text, media and location headers, footers, custom fields, buttons, carousels, Flows, expiry and quality updates | [editor](src/screens/TemplateEditor.tsx) · [template functions](convex/templates.ts) |
| Campaigns | Test sends, all or selected contacts, failed audiences, personalized previews, scheduling, expiry, pause, cancel, retry and uncertain-send review | [send wizard](src/screens/Send.tsx) · [workers](convex/campaigns.ts) |
| Reports | Campaign progress, per-message events, template spend and engagement by product, benchmarks and comparisons when data is available | [report](src/screens/CampaignReport.tsx) · [metrics](convex/lib/templateMetrics.ts) |
| Webhooks | Verification, signatures, account and phone filtering, inbound media, duplicate suppression, status ordering, recovery, hidden identifiers, marketing preferences and template changes | [HTTP routes](convex/http.ts) · [ingestion](convex/whatsapp/webhook.ts) |
| Account | Test-mode switch, test-number list, display name and number quality, account events and alerts | [optional settings panels](src/screens/Settings.tsx) · [settings functions](convex/settings.ts) |
| Dispatch | Shared send checks, Cloud API, optional Marketing Messages API, opt-outs, service windows, attempt tracking and delivery reconciliation | [sender](convex/whatsapp/send.ts) · [delivery](convex/lib/delivery.ts) |

## Where your business rules belong

- Store the link from your own records to a contact ID in your application's tables. Add message fields in [CONTACT_FIELDS](convex/lib/templates.ts). Pass the contacts chosen by your own filters to `SendScreen.initialContactIds`.
- Customize authorization in [access.ts](convex/lib/access.ts), audience rules in [audience.ts](convex/lib/audience.ts), and inbound behavior in [hooks.ts](convex/lib/hooks.ts). Automatic replies start disabled.
- Use `renderContactDetails`, `messageActions` and `headerAction` for your own controls. The chat never needs to know how your application organizes people.

## Defaults and limits

This version assumes one WhatsApp Business Account, one sending number and one trusted staff team per backend. Staff share chat history. Campaign planning and recipient views read whole groups, so the starter suits modest lists. Larger lists need paginated or batched planning. Each host decides its own sign-in, consent, data retention, and file access rules.

**Test mode starts on.** It limits recipients. Test sends still go to WhatsApp when real credentials are configured. Submitting templates, publishing Flows and uploading examples can change the connected account even in test mode. Nothing in the install, build or tests performs those operations.
