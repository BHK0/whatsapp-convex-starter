import { defineSchema, defineTable } from "convex/server";
import { vChat } from "./lib/chat";
import { v } from "convex/values";

export const vMetaCategory = v.union(v.literal("MARKETING"), v.literal("UTILITY"));
export const vTemplateStatus = v.union(
  v.literal("draft"),
  v.literal("PENDING"),
  v.literal("APPROVED"),
  v.literal("REJECTED"),
  v.literal("PAUSED"),
  v.literal("DISABLED"),
);
export const vButtonAction = v.string();
/** A template button. No `type` = a quick reply (how every older template stored it). */
export const vButtonType = v.union(v.literal("QUICK_REPLY"), v.literal("URL"), v.literal("PHONE_NUMBER"), v.literal("COPY_CODE"), v.literal("FLOW"));
export const vCardText = v.object({ text: v.string(), button: v.string(), url: v.string() });
export const vTemplateCardInput = v.object({ ...vCardText.fields, storageId: v.id("_storage") });
export const vTemplateCard = v.object({ ...vTemplateCardInput.fields, mediaId: v.optional(v.string()), uploadedAt: v.optional(v.number()) });
export const vTemplateButton = v.object({
  text: v.string(),
  /** Only a quick reply records an answer; every other kind is "none". */
  action: vButtonAction,
  type: v.optional(vButtonType),
  /** URL: the page it opens (https). */
  url: v.optional(v.string()),
  /** PHONE_NUMBER: the number it calls, with its country code. */
  phone: v.optional(v.string()),
  /** COPY_CODE: the code the contact copies. */
  code: v.optional(v.string()),
  flowId: v.optional(v.string()),
  flowScreen: v.optional(v.string()),
});
/** What a button looks like at Meta (types, texts and targets), without our actions. */
export const vMetaButton = v.object({
  type: vButtonType,
  flowId: v.optional(v.string()),
  flowScreen: v.optional(v.string()),
  text: v.string(),
  url: v.optional(v.string()),
  phone: v.optional(v.string()),
  code: v.optional(v.string()),
});
export const vHeaderFormat = v.union(v.literal("TEXT"), v.literal("IMAGE"), v.literal("VIDEO"), v.literal("DOCUMENT"), v.literal("LOCATION"));
/** The part above the body: a short line of text, a picture, a video, a file or a place. */
export const vTemplateHeader = v.object({
  format: vHeaderFormat,
  /** TEXT: up to 60 characters; may hold the contact name once. */
  text: v.optional(v.string()),
  /** IMAGE / VIDEO / DOCUMENT: our stored copy, sent by link with every message. */
  storageId: v.optional(v.id("_storage")),
  mime: v.optional(v.string()),
  filename: v.optional(v.string()),
  size: v.optional(v.number()),
  /** LOCATION: the place sent with every message. */
  location: v.optional(
    v.object({ latitude: v.number(), longitude: v.number(), name: v.optional(v.string()), address: v.optional(v.string()) }),
  ),
});
export const vAudienceKind = v.union(v.literal("all"), v.literal("selected"), v.literal("test"), v.literal("failed"));
export const vAudience = v.object({
  kind: vAudienceKind,
  contactIds: v.optional(v.array(v.id("contacts"))),
  campaignId: v.optional(v.id("campaigns")),
});
export const vCampaignStatus = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("paused"),
  v.literal("done"),
);
export const vRecipientStatus = v.union(
  v.literal("accepted"),
  v.literal("held"),
  v.literal("queued"),
  v.literal("sending"),
  v.literal("uncertain"),
  v.literal("sent"),
  v.literal("delivered"),
  v.literal("read"),
  v.literal("failed"),
  v.literal("blocked"),
);
export const vCampaignCounts = v.object({
  total: v.number(),
  queued: v.number(),
  sending: v.number(),
  accepted: v.optional(v.number()),
  held: v.optional(v.number()),
  sent: v.number(),
  delivered: v.number(),
  read: v.number(),
  failed: v.number(),
  blocked: v.number(),
  uncertain: v.optional(v.number()),
});
export const vMetaPhone = v.object({
  verifiedName: v.optional(v.string()),
  displayPhoneNumber: v.optional(v.string()),
  nameStatus: v.optional(v.string()),
  newNameStatus: v.optional(v.string()),
  qualityRating: v.optional(v.string()),
  throughputLevel: v.optional(v.string()),
  canSendMessage: v.optional(v.string()),
  sipOnly: v.optional(v.boolean()),
  messagingLimit: v.optional(v.string()),
  marketingOnboardingStatus: v.optional(v.string()),
  checkedAt: v.number(),
  error: v.optional(v.string()),
});
export const vMessageKind = v.union(
  v.literal("text"),
  v.literal("template"),
  v.literal("button"),
  v.literal("interactive"),
  v.literal("media"),
  // An emoji put on (or, with an empty body, taken off) another message. Never a bubble of its own:
  // inbox.messages folds it into the message it marks.
  v.literal("reaction"),
  v.literal("other"),
);
/** The id of a message row (whatsapp/media.ts takes it from here). */
export const vMessageId = v.id("messages");
export const vMediaType = v.union(
  v.literal("image"),
  v.literal("video"),
  v.literal("audio"),
  v.literal("voice"),
  v.literal("document"),
  v.literal("sticker"),
);
/** A file on a message. Inbound: WhatsApp's media id, copied into our storage by whatsapp/media.ts. Outbound: our stored upload. */
export const vMedia = v.object({
  type: vMediaType,
  mime: v.optional(v.string()),
  filename: v.optional(v.string()),
  caption: v.optional(v.string()),
  waMediaId: v.optional(v.string()),
  storageId: v.optional(v.id("_storage")),
  size: v.optional(v.number()),
  /** pending: not copied yet; done: in storage; failed / too_large: not copied */
  state: v.union(v.literal("pending"), v.literal("done"), v.literal("failed"), v.literal("too_large")),
  attempts: v.optional(v.number()),
});
export const vLocation = v.object({
  latitude: v.number(),
  longitude: v.number(),
  name: v.optional(v.string()),
  address: v.optional(v.string()),
});
export const vContactCard = v.object({ name: v.string(), phones: v.array(v.string()) });
export const vMessageStatus = v.union(
  v.literal("accepted"),
  v.literal("held"),
  v.literal("queued"),
  v.literal("dispatching"),
  v.literal("uncertain"),
  v.literal("sent"),
  v.literal("delivered"),
  v.literal("read"),
  v.literal("failed"),
  v.literal("blocked"),
  v.literal("received"),
);
/** The newest message a stored tick was computed from (a later message means: compute again). */
const vTickNewest = v.optional(v.object({ id: v.id("messages"), at: v.number() }));
/** On conversations: the ticks of the chat-list line. */
export const vConversationTick = v.object({
  direction: v.optional(v.union(v.literal("in"), v.literal("out"))),
  status: v.optional(vMessageStatus),
  /** The message the line shows, and the newest message the tick was computed from. */
  messageId: v.optional(v.id("messages")),
  newest: vTickNewest,
});

export default defineSchema({
  settings: defineTable({
    testMode: v.boolean(),
    extraTestRecipients: v.optional(v.array(v.string())),
  }),

  auditLog: defineTable({
    at: v.number(),
    actorEmail: v.string(),
    action: v.string(),
    detail: v.string(),
  }).index("by_at", ["at"]),

  // Keys are phone digits or "bsuid:<id>". State survives chat and contact deletion.
  whatsappIdentities: defineTable({
    key: v.string(),
    canonical: v.optional(v.string()),
    historyFor: v.optional(v.string()),
    target: v.optional(v.string()),
    identityAt: v.optional(v.number()),
    stopped: v.optional(v.boolean()),
    preferenceAt: v.optional(v.number()),
    blocked: v.optional(v.boolean()),
  }).index("by_key", ["key"]).index("by_history", ["historyFor"]),

  contacts: defineTable({
    name: v.string(),
    phone: v.string(),
    greetingName: v.optional(v.string()),
    fields: v.optional(v.record(v.string(), v.string())),
    isTest: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_phone", ["phone"])
    .index("by_isTest", ["isTest"]),

  templates: defineTable({
    importReview: v.optional(v.boolean()),
    resetTtl: v.optional(v.boolean()),
    ttlSeconds: v.optional(v.number()),
    cards: v.optional(v.array(vTemplateCard)),
    /** A changed template is unsendable until submitted and re-approved. */
    editFrom: v.optional(v.union(v.literal("APPROVED"), v.literal("PAUSED"), v.literal("REJECTED"))),
    approvedEdits: v.optional(v.array(v.number())),
    submissionStartedAt: v.optional(v.number()),
    name: v.string(),
    /** Arabic display name for the UI; `name` is Meta's technical name. */
    title: v.optional(v.string()),
    language: v.string(),
    metaCategory: vMetaCategory,
    bodyText: v.string(),
    exampleName: v.string(),
    buttons: v.array(vTemplateButton),
    header: v.optional(vTemplateHeader),
    /** Small grey line under the body (up to 60 characters, no variables). */
    footer: v.optional(v.string()),
    status: vTemplateStatus,
    metaTemplateId: v.optional(v.string()),
    rejectedReason: v.optional(v.string()),
    lastSyncedAt: v.optional(v.number()),
    submittedAt: v.optional(v.number()),
    /** The last raw status/event string Meta sent (e.g. FLAGGED, IN_APPEAL), kept even when mapped. */
    metaStatusRaw: v.optional(v.string()),
    /** GREEN | YELLOW | RED | UNKNOWN from message_template_quality_update. */
    qualityScore: v.optional(v.string()),
    qualityUpdatedAt: v.optional(v.number()),
    /** Latest provider timestamps applied, so an older webhook never overwrites newer state. */
    statusEventAt: v.optional(v.number()),
    categoryEventAt: v.optional(v.number()),
    /** Category change reported by Meta (template_category_update). Changes the price. */
    categoryChange: v.optional(
      v.object({
        kind: v.union(v.literal("impending"), v.literal("completed")),
        previousCategory: v.optional(v.string()),
        newCategory: v.string(),
        correctCategory: v.optional(v.string()),
        effectiveAt: v.optional(v.number()),
        at: v.number(),
      }),
    ),
    /** Body text Meta reports after a components update (message_template_components_update). */
    metaBodyText: v.optional(v.string()),
    componentsEventAt: v.optional(v.number()),
    /** Content ordering between refresh and webhook. */
    contentRevision: v.optional(v.number()),
    contentRevisionAt: v.optional(v.number()), // our clock when the revision last moved
    contentObservedAt: v.optional(v.number()), // latest observation applied (webhook provider time or refresh start)
    refetchScheduledAt: v.optional(v.number()),
    /** +1 on every effective approval-status change (APPROVED -> PAUSED -> APPROVED counts twice). */
    approvalRevision: v.optional(v.number()),
    /** Where the latest applied status observation came from (same-second tie handling). */
    statusEventSource: v.optional(v.union(v.literal("webhook"), v.literal("refresh"), v.literal("submit"))),
    /** Meta's quick-reply labels differ from ours (or could not be read): every send waits for an admin. */
    buttonsPending: v.optional(
      v.union(
        v.null(),
        v.object({
          labels: v.union(v.array(v.string()), v.null()),
          /** "changed": Meta's buttons with their kinds and targets, same order as labels. */
          buttons: v.optional(v.array(vMetaButton)),
          reason: v.union(v.literal("changed"), v.literal("unreadable"), v.literal("verify")),
          /** OUR server clock when the block was set. */
          at: v.optional(v.number()),
        }),
      ),
    ),
    /** Earlier bodies replaced by Meta's approved text. */
    bodyHistory: v.optional(v.array(v.object({ bodyText: v.string(), replacedAt: v.number(), source: v.string() }))),
    contentChangedAt: v.optional(v.number()),
    contentChangeAcknowledgedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_name", ["name"])
    .index("by_status", ["status"]),

  campaigns: defineTable({
    templateId: v.id("templates"),
    templateName: v.string(),
    audience: vAudience,
    status: vCampaignStatus,
    /** Legacy: live counts are in campaignCounts (a status update must not touch this row). */
    counts: v.optional(vCampaignCounts),
    skippedAlreadySent: v.number(),
    createdBy: v.string(),
    createdAt: v.number(),
    startedAt: v.optional(v.number()),
    scheduledAt: v.optional(v.number()),
    scheduledBy: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    endReason: v.optional(v.union(v.literal("expired"), v.literal("cancelled"))),
    finishedAt: v.optional(v.number()),
    pausedReason: v.optional(v.string()),
    testMode: v.boolean(),
    /** The template content the preview covered (revision + hash). A change pauses the campaign. */
    templateRevision: v.optional(v.number()),
    templateContentHash: v.optional(v.string()),
    templateApprovalRevision: v.optional(v.number()),
    templateBodyHash: v.optional(v.string()),
    templateButtonsHash: v.optional(v.string()),
    /** The version shown at review time (for before/after). */
    templateReviewedBody: v.optional(v.string()),
    templateReviewedButtons: v.optional(v.array(vTemplateButton)),
    templateChangePending: v.optional(v.boolean()),
  })
    .index("by_createdAt", ["createdAt"])
    .index("by_status", ["status"]),

  /**
   * One row per campaign: its live per-status counts. Kept apart from the campaign so the many
   * status updates of a send do not re-run everything that reads the campaign itself.
   */
  campaignCounts: defineTable({
    campaignId: v.id("campaigns"),
    counts: vCampaignCounts,
  }).index("by_campaign", ["campaignId"]),

  /** One row: the last read-only poll of the phone number at Meta (apart from settings, read everywhere). */
  metaPhone: defineTable(vMetaPhone.fields),

  campaignRecipients: defineTable({
    campaignId: v.id("campaigns"),
    contactId: v.id("contacts"),
    phone: v.string(),
    renderedName: v.string(),
    personalizationHash: v.optional(v.string()),
    status: vRecipientStatus,
    waMessageId: v.optional(v.string()),
    messageId: v.optional(v.id("messages")),
    errorCode: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    /** Per-recipient claim: a new id each time the worker takes this row to send it. */
    attemptId: v.optional(v.string()),
    attemptAt: v.optional(v.number()),
    /** Set by campaigns.resolveUncertain(resend): the admin accepted a possible duplicate for this row. */
    resendApprovedAt: v.optional(v.number()),
    /**
     * Resend approval: these earlier uncertain attempts are waived for exactly ONE new attempt of this row.
     * `resendWaiverAttempt` is that attempt's id once claimed; the waiver ends when it finishes.
     */
    resendWaiver: v.optional(v.array(v.id("messages"))),
    resendWaiverAttempt: v.optional(v.string()),
    /** An uncertain row the admin closed as "failed, do not resend": retryFailed never re-queues it. */
    noResend: v.optional(v.boolean()),
    queuedAt: v.number(),
    claimedAt: v.optional(v.number()),
    sentAt: v.optional(v.number()),
    deliveredAt: v.optional(v.number()),
    readAt: v.optional(v.number()),
    failedAt: v.optional(v.number()),
    updatedAt: v.number(),
    templateId: v.id("templates"),
    testCampaign: v.boolean(),
  })
    .index("by_campaign_status", ["campaignId", "status"])
    .index("by_campaign_contact", ["campaignId", "contactId"])
    .index("by_contact", ["contactId"])
    .index("by_phone", ["phone"])
    .index("by_phone_template", ["phone", "templateId"])
    .index("by_status_attemptAt", ["status", "attemptAt"])
    .index("by_waMessageId", ["waMessageId"]),

  conversations: defineTable({
    lastAutoReplyAt: v.optional(v.number()),
    blockedAt: v.optional(v.number()),
    blockPendingAt: v.optional(v.number()),
    phone: v.string(), // international digits or a prefixed BSUID; unique (enforced via by_phone)
    contactId: v.optional(v.id("contacts")),
    profileName: v.optional(v.string()),
    lastInboundAt: v.optional(v.number()),
    lastMessageAt: v.number(),
    lastPreview: v.string(),
    unreadCount: v.number(),
    /** Stored chat-list tick (lib/ticks.ts). */
    tick: v.optional(vConversationTick),
  })
    .index("by_phone", ["phone"])
    .index("by_lastMessageAt", ["lastMessageAt"])
    .index("by_unread", ["unreadCount"])
    .index("by_contact", ["contactId"]),

  messages: defineTable({
    chat: v.optional(vChat),
    previewUrl: v.optional(v.boolean()),
    conversationId: v.id("conversations"),
    phone: v.string(),
    direction: v.union(v.literal("in"), v.literal("out")),
    kind: vMessageKind,
    body: v.string(),
    buttons: v.optional(v.array(v.string())),
    /** Template sends: the kind of each button above, same order (absent = all quick replies). */
    buttonTypes: v.optional(v.array(vButtonType)),
    /** Template sends: the header's text line and the footer, as the contact saw them. */
    headerText: v.optional(v.string()),
    footer: v.optional(v.string()),
    buttonPayload: v.optional(v.string()),
    media: v.optional(vMedia),
    location: v.optional(vLocation),
    contacts: v.optional(v.array(vContactCard)),
    waMessageId: v.optional(v.string()),
    /**
     * WhatsApp's id of the earlier message this one points at: the message a reply quotes, the template
     * a pressed button belongs to, or (kind "reaction") the message the emoji is on.
     */
    contextWaMessageId: v.optional(v.string()),
    /** The contact forwarded this message from another chat. */
    forwarded: v.optional(v.boolean()),
    status: vMessageStatus,
    errorCode: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    campaignId: v.optional(v.id("campaigns")),
    recipientId: v.optional(v.id("campaignRecipients")),
    templateId: v.optional(v.id("templates")),
    sentByEmail: v.optional(v.string()),
    /** `message_status` from the send API response for paced templates (accepted, held_for_quality_assessment, paused). */
    sendState: v.optional(v.string()),
    pricingCategory: v.optional(v.string()),
    billable: v.optional(v.boolean()),
    /** The campaign attempt this message belongs to (campaign sends only). */
    attemptId: v.optional(v.string()),
    /** A test send (test-mode campaign, single test send, or any send made while test mode was on). */
    isTest: v.optional(v.boolean()),
    /** A manual template send the user confirmed despite a possible duplicate. */
    duplicateConfirmed: v.optional(v.boolean()),
    contactId: v.optional(v.id("contacts")),
    /** Manual sends: who asked for it (re-authorised at dispatch). */
    actorUserId: v.optional(v.string()),
    /** Template sends: content hash and greeting at prepare; the payload is rebuilt at dispatch and must match. */
    preparedContentHash: v.optional(v.string()),
    sampleData: v.optional(v.boolean()),
    personalizationHash: v.optional(v.string()),
    autoReplyFor: v.optional(v.id("messages")),
    flowSource: v.optional(v.id("messages")),
    flowAnswers: v.optional(v.string()),
    greetingName: v.optional(v.string()),
    dispatchAt: v.optional(v.number()),
    createdAt: v.number(),
    statusAt: v.optional(v.number()),
  })
    .index("by_conversation", ["conversationId", "createdAt"])
    .index("by_direction_kind", ["direction", "kind", "createdAt"])
    .index("by_status", ["status", "createdAt"])
    .index("by_phone", ["phone", "createdAt"])
    .index("by_phone_template", ["phone", "templateId"])
    .index("by_contact", ["contactId"])
    .index("by_waMessageId", ["waMessageId"]),

  // Full per-message history: local steps (queued, blocked, api_accepted, api_error) and
  // every status webhook (sent, delivered, read, failed, played...). Statuses for unknown
  // waMessageIds are kept with matched=false.
  messageEvents: defineTable({
    pendingUserId: v.optional(v.string()),
    messageId: v.optional(v.id("messages")),
    waMessageId: v.optional(v.string()),
    status: v.string(),
    source: v.union(v.literal("local"), v.literal("api"), v.literal("webhook")),
    at: v.number(), // Meta's own timestamp for webhooks, our clock otherwise
    receivedAt: v.number(),
    matched: v.boolean(),
    errorCode: v.optional(v.string()),
    errorTitle: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    errorDetails: v.optional(v.string()),
    pricingCategory: v.optional(v.string()),
    pricingModel: v.optional(v.string()),
    pricingType: v.optional(v.string()),
    billable: v.optional(v.boolean()),
    conversationOriginType: v.optional(v.string()),
    metaConversationId: v.optional(v.string()),
    sendState: v.optional(v.string()),
    /** Stable de-duplication key for webhook events (waMessageId|status|provider timestamp). */
    eventKey: v.optional(v.string()),
    repeats: v.optional(v.number()),
  })
    .index("by_eventKey", ["eventKey"])
    .index("by_message", ["messageId", "at"])
    .index("by_waMessageId", ["waMessageId"])
    .index("by_matched", ["matched", "receivedAt"]),

  // Signed webhook bodies whose processing threw: kept so nothing Meta sent is lost.
  webhookFailures: defineTable({
    at: v.number(),
    error: v.string(),
    body: v.string(), // complete raw body bounded by MAX_WEBHOOK_BYTES at ingress
    reprocessedAt: v.optional(v.number()),
  })
    .index("by_at", ["at"])
    .index("by_reprocessedAt", ["reprocessedAt"]),

  // Account-level webhooks (display name, quality/limits, account updates, alerts,
  // capabilities), template webhooks (as history) and any unhandled field.
  accountEvents: defineTable({
    at: v.number(), // Meta's entry.time when present, else receipt time
    receivedAt: v.number(),
    field: v.string(),
    summary: v.string(), // short Arabic summary for the UI
    severity: v.union(v.literal("info"), v.literal("warning"), v.literal("critical")),
    handled: v.boolean(),
    raw: v.string(), // JSON of change.value (truncated to 8 KB)
    /** field|provider time|content hash; a repeat increments `repeats` instead of a new row. */
    eventKey: v.optional(v.string()),
    repeats: v.optional(v.number()),
  })
    .index("by_eventKey", ["eventKey"])
    .index("by_field_at", ["field", "at"])
    .index("by_receivedAt", ["receivedAt"])
    .index("by_field", ["field", "receivedAt"]),
});
