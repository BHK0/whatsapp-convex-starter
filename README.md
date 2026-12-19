# <img src="docs/images/mark.svg" width="36" height="36" align="absmiddle" alt=""> WhatsApp for Convex

A **WhatsApp Business API** starter with a Convex backend and optional Arabic, right-to-left React screens for chat, templates and campaigns.

**[Use this template](https://github.com/BHK0/whatsapp-convex-starter/generate)** &nbsp;·&nbsp; [Guide](docs/customize.md) &nbsp;·&nbsp; [React example](examples/HostScreens.tsx)

<p>
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png">
  <source media="(max-width: 600px)" srcset="docs/images/chat.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/inbox-dark.png">
  <img src="docs/images/inbox.png" alt="Arabic WhatsApp inbox showing a pickup notification, a customer’s question and a staff reply with a heart reaction." width="100%">
</picture>
</p>

*Noura asks about pickup. The team replies within the 24-hour service window.*

## Quick start

[Create your copy](https://github.com/BHK0/whatsapp-convex-starter/generate), clone it and run the checks with Node.js 22.14.

```sh
npm ci
npm run check
```

The tests and UI build need **no Convex project or API keys**. WhatsApp requests are mocked.

[Connect WhatsApp](docs/customize.md#server-configuration) · [Use only the backend](docs/customize.md#choose-the-parts-to-keep)

## Make it yours

- **Chat** — Embed the [inbox](src/screens/Inbox.tsx) or a [single chat](src/screens/InboxConversation.tsx) in a customer record.
- **Templates** — Add [personalized fields](convex/lib/templates.ts) or link a Flow in the [editor](src/screens/TemplateEditor.tsx).
- **Campaigns** — Pass contact IDs to [SendScreen](src/screens/Send.tsx) and [track delivery](src/screens/Campaign.tsx).
- **Webhooks** — Handle verified replies in [onInbound](convex/lib/hooks.ts) after duplicate checks.

<p>
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/campaign-mobile-dark.png">
  <source media="(max-width: 600px)" srcset="docs/images/campaign-mobile.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/campaign-dark.png">
  <img src="docs/images/campaign.png" width="100%" alt="An appointment reminder with confirm and reschedule buttons, alongside sample campaign totals. 228 of 240 messages were delivered or read.">
</picture>
</p>

*In this sample campaign, 228 of 240 reminders were delivered, including 168 that were read.*

[Explore all modules](docs/customize.md#module-reference) · [Customize staff access](convex/lib/access.ts)

> [!IMPORTANT]
> With live credentials, **test messages reach real phones** on the test list. Submitting templates and publishing Flows also affect your account.
