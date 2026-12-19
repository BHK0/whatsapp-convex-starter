import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Fallback for template webhooks: pull statuses from Meta while any template is PENDING.
crons.interval("refresh pending templates", { minutes: 10 }, internal.templates.refreshPendingCron, {});

// Account webhooks (display name, quality, alerts) are not covered by a WABA callback
// override, so they may never reach us on the shared app: poll the phone number (GET only).
crons.interval("poll phone number status", { minutes: 30 }, internal.whatsapp.graph.pollPhone, {});

// Claims older than any action can run become uncertain (or definite not-sent), never re-queued.
crons.interval("sweep stale send claims", { minutes: 5 }, internal.campaigns.sweepStaleClaims, {});

export default crons;
