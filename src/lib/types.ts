import type { TemplateCard } from "../../convex/lib/templates";
import type { Doc } from "../../convex/_generated/dataModel";
export type Contact = Doc<"contacts">;
export type ButtonAction = string;
export type TemplateStatus = "draft" | "PENDING" | "APPROVED" | "REJECTED" | "PAUSED" | "DISABLED";
export type MetaCategory = "MARKETING" | "UTILITY";

export type ButtonType = "QUICK_REPLY" | "URL" | "PHONE_NUMBER" | "COPY_CODE" | "FLOW";
export interface TemplateButton {
  flowId?: string;
  flowScreen?: string;
  text: string;
  /** only a quick reply records an answer; every other kind is "none" */
  action: ButtonAction;
  /** absent = a quick reply */
  type?: ButtonType;
  url?: string;
  phone?: string;
  code?: string;
}

export type HeaderFormat = "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION";
export interface TemplateLocation {
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
}
/** The part above the body: a line of text, a picture, a video, a file or a place. */
export interface TemplateHeader {
  format: HeaderFormat;
  text?: string;
  storageId?: string;
  mime?: string;
  filename?: string;
  size?: number;
  location?: TemplateLocation;
}

export interface Template {
  importReview?: boolean;
  ttlSeconds?: number;
  cards?: TemplateCard[];
  cardUrls?: (string | null)[];
  editFrom?: "APPROVED" | "PAUSED" | "REJECTED";
  _id: string;
  /** Display title for staff. */
  title?: string;
  /** Meta's system name (latin); only shown as a small detail on the template's own page. */
  name: string;
  language: string;
  metaCategory: MetaCategory;
  bodyText: string;
  exampleName: string;
  buttons: TemplateButton[];
  header?: TemplateHeader;
  /** the header's picture, video or file, to show */
  headerUrl?: string | null;
  footer?: string;
  status: TemplateStatus;
  rejectedReason?: string;
  lastSyncedAt?: number;
  /** Meta's quality rating, when it has one. */
  quality?: string; // GREEN / YELLOW / RED / UNKNOWN
  /** The category Meta charges today (may differ from the one requested). */
  effectiveCategory?: string;
  /** Set when Meta moves (or will move) the template to another category; it changes the price. */
  categoryChange?: { from?: string; to: string; at?: number; effectiveAt?: number; pending: boolean };
  /** Meta's raw status when it says more than `status` (FLAGGED, IN_APPEAL, LOCKED…). */
  metaStatusRaw?: string;
  /** WhatsApp approved a different text, which the app adopted; true until an admin acknowledges it. */
  contentChangePending?: boolean;
  contentChangedAt?: number;
  contentRevision?: number;
  /** WhatsApp changed the quick-reply buttons: nothing is sent with this template until an admin confirms each one */
  buttonsPending?: {
    labels: string[] | null;
    /** the same buttons with their kinds and targets */
    buttons?: (Omit<TemplateButton, "action"> & { type: ButtonType })[];
    reason: "changed" | "unreadable" | "verify";
  } | null;
  /** any non-null reason: the template cannot be sent right now (campaign, manual or test) */
  sendBlocked?: { reason: SendBlockedReason | null } | null;
}

export type SendBlockedReason = "buttons_changed" | "buttons_unreadable" | "verifying" | "content_ack";

export interface TemplateInput {
  language?: string;
  ttlSeconds?: number;
  cards?: TemplateCard[];
  id?: string;
  title?: string;
  name: string;
  metaCategory: MetaCategory;
  bodyText: string;
  exampleName: string;
  buttons: TemplateButton[];
  header?: TemplateHeader;
  footer?: string;
}

export type AudienceKind = "all" | "selected" | "test" | "failed";
export interface Audience {
  kind: AudienceKind;
  contactIds?: string[];
  campaignId?: string;
}

export type CampaignStatus = "queued" | "running" | "paused" | "done";
export type RecipientStatus =
  | "queued"
  | "sending"
  | "accepted"
  | "held"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "blocked"
  | "uncertain";

export interface RecipientCounts {
  total: number;
  queued: number;
  sending: number;
  held: number;
  accepted: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  blocked: number;
  /** Sent to WhatsApp but no answer came back: may or may not have arrived. */
  uncertain: number;
}

export interface CampaignTiming {
  scheduledAt?: number;
  expiresAt?: number;
}

export interface Campaign extends CampaignTiming {
  endReason?: "expired" | "cancelled";
  _id: string;
  templateId: string;
  templateName: string;
  templateTitle?: string;
  audience: Audience;
  /** Failed recipients that "retry" would really re-queue (definite failures, no WhatsApp id). */
  retryableFailed?: number;
  /** failed rows that retry will not touch: closed as "do not resend" */
  failedClosedNoResend?: number;
  /** failed rows that retry will skip because the number was (or may have been) reached already */
  failedDuplicateBlocked?: number;
  /** why the other failed rows are not retried; with retryableFailed they add up to the failed count */
  notRetryable?: {
    closedNoResend: number;
    sentInOtherCampaign: number;
    mayHaveArrived: number;
    restricted?: number;
    contactChanged: number;
    deliveryFailedAfterAccept: number;
    /** another campaign has it queued or in progress */
    pendingInOtherCampaign?: number;
  };
  /** paused because the template's text or approval changed after review; an admin must accept the change */
  templateChangePending?: boolean;
  /** exactly what would be accepted: show it, and send its revision values back */
  pendingTemplate?: PendingTemplate | null;
  status: CampaignStatus;
  counts: RecipientCounts;
  createdBy: string;
  createdAt: number;
  testMode: boolean;
  pausedReason?: string;
  skippedAlreadySent?: number;
}

export type TemplateChangeCause = "content" | "buttons" | "approval";
export interface PendingTemplate {
  revision: number;
  approvalRevision: number;
  contentHash: string;
  status: string;
  bodyText: string;
  buttons: TemplateButton[];
  cause: TemplateChangeCause[];
  /** the version the admin reviewed before (null for older campaigns) */
  reviewed?: { bodyText: string; buttons: TemplateButton[] } | null;
}

export interface Recipient {
  _id: string;
  contactId: string;
  name: string;
  phone: string;
  status: RecipientStatus;
  /** The result was unknown and an admin closed it without resending. */
  closedUncertain?: boolean;
  messageId?: string;
  errorCode?: string | number;
  /** Plain Arabic explanation of the failure. */
  errorArabic?: string;
  /** Meta's raw error text (shown only under "technical details"). */
  errorMessage?: string;
  updatedAt?: number;
}

export interface CampaignPreview {
  health?: {
    blocked: boolean;
    status?: string;
    sipOnly?: boolean;
    marketing?: string;
    limit?: number;
    unlimited?: boolean;
    estimatedRemaining?: number;
  };
  count: number;
  /** How many real contacts the audience has (differs from count in test mode). */
  audienceCount?: number;
  alreadySent: number;
  testModeLimited: boolean;
  samples: Array<{ name: string; phone: string; body: string; headerText?: string; urls?: string[] }>;
  stopped?: number;
  blocked?: number;
  incomplete?: { name: string; phone: string; missing: string[] }[];
  buttons: string[];
  /** Must be passed to start(); the server refuses a start whose preview is out of date. */
  previewToken?: string;
}

export interface Conversation {
  blockedAt?: number;
  _id: string;
  phone: string;
  contactId?: string;
  contactName?: string;
  contactGreetingName?: string;
  profileName?: string;
  lastInboundAt?: number;
  lastMessageAt?: number;
  lastPreview?: string;
  /** the latest message: who sent it and (for ours) how far it got, for the ticks in the list */
  lastDirection?: "in" | "out";
  lastStatus?: MessageStatus;
  unreadCount: number;
  contactIsTest?: boolean;
  /** this number may receive messages while test mode is on */
  isTestNumber?: boolean;
}

export type InboxFilter = { kind: "all" } | { kind: "unread" };
export interface InboxFilters {
  unread: number;
  testMode?: boolean;
  testModeSettling?: number;
}

export type MessageStatus =
  | "queued"
  | "dispatching"
  | "accepted"
  | "held"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "blocked"
  | "uncertain"
  | "received";
/** "reaction" rows are folded into the message they mark; a chat never lists one. */
export type MessageKind = "text" | "template" | "button" | "interactive" | "media" | "reaction" | "other";

export interface MessageMedia {
  type: "image" | "video" | "audio" | "voice" | "document" | "sticker";
  mime?: string;
  filename?: string;
  caption?: string;
  size?: number;
  /** pending: still being copied from WhatsApp */
  state: "pending" | "done" | "failed" | "too_large";
  url?: string;
  canRetry?: boolean;
}

/** The earlier message a reply quotes, as much of it as the quote shows. */
export interface QuotedMessage {
  _id: string;
  direction: "in" | "out";
  kind?: MessageKind;
  /** its words; a file's caption (may be empty) */
  body: string;
  mediaType?: MessageMedia["type"];
  filename?: string;
  /** a small copy of a quoted picture */
  thumbUrl?: string;
}

export interface Message {
  _id: string;
  direction: "in" | "out";
  kind: MessageKind;
  body: string;
  buttonPayload?: string;
  /** Raw JSON input. A flowSource links this response to our outbound Flow. */
  flowAnswers?: string;
  flowSource?: string;
  templateId?: string;
  campaignId?: string;
  pricingCategory?: string;
  billable?: boolean;
  sendState?: string;
  statusAt?: number;
  /** the message this one answers */
  quoted?: QuotedMessage;
  /** emoji on this message: the contact's and ours (the business number has one for all its users) */
  reactions?: { theirs?: string; ours?: string };
  /** forwarded by the contact from another chat */
  forwarded?: boolean;
  /** WhatsApp knows this message, so it can be answered and (a contact's message) reacted to */
  onWhatsApp?: boolean;
  buttons?: string[];
  listLabel?: string;
  linkUrl?: string;
  /** template sends: the kind of each button (absent = all quick replies) */
  buttonTypes?: ButtonType[];
  /** template sends: the header's text line and the footer */
  headerText?: string;
  footer?: string;
  media?: MessageMedia;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  contacts?: { name: string; phones: string[] }[];
  status: MessageStatus;
  errorCode?: string | number;
  errorArabic?: string;
  errorMessage?: string;
  sentByEmail?: string;
  /** Arabic display name of whoever sent it ("رد تلقائي" for auto-replies). */
  sentByName?: string;
  createdAt: number;
}

/** One step in a sent message's life, as Meta reported it. */
export type MessageEventStatus =
  | "queued"
  | "blocked"
  | "failed"
  | "api_accepted"
  | "api_error"
  | "api_uncertain"
  | "accepted"
  | "held"
  | "sent"
  | "delivered"
  | "read"
  | "played";
export interface MessageEvent {
  status: MessageEventStatus | string;
  at: number;
  errorCode?: string | number;
  errorArabic?: string;
  errorTitle?: string;
  errorMessage?: string;
  errorDetails?: string;
  /** Meta's pacing state on send: accepted, held_for_quality_assessment, paused. */
  sendState?: string;
  pricingCategory?: string;
  billable?: boolean;
}

/** What any single send (test send, reply, template to one person) returns. */
export interface SendOutcome {
  status: "accepted" | "held" | "sent" | "failed" | "blocked" | "uncertain";
  errorCode?: string | number;
  errorArabic?: string;
  errorMessage?: string;
  rateLimited?: boolean;
}
