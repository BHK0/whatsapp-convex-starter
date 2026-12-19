/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as campaigns from "../campaigns.js";
import type * as contacts from "../contacts.js";
import type * as crons from "../crons.js";
import type * as http from "../http.js";
import type * as inbox from "../inbox.js";
import type * as lib_access from "../lib/access.js";
import type * as lib_audience from "../lib/audience.js";
import type * as lib_chat from "../lib/chat.js";
import type * as lib_delivery from "../lib/delivery.js";
import type * as lib_eligibility from "../lib/eligibility.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_flowResponse from "../lib/flowResponse.js";
import type * as lib_hash from "../lib/hash.js";
import type * as lib_hooks from "../lib/hooks.js";
import type * as lib_identity from "../lib/identity.js";
import type * as lib_media from "../lib/media.js";
import type * as lib_metaErrors from "../lib/metaErrors.js";
import type * as lib_personalization from "../lib/personalization.js";
import type * as lib_phone from "../lib/phone.js";
import type * as lib_sendGuard from "../lib/sendGuard.js";
import type * as lib_sendOutcome from "../lib/sendOutcome.js";
import type * as lib_signature from "../lib/signature.js";
import type * as lib_status from "../lib/status.js";
import type * as lib_store from "../lib/store.js";
import type * as lib_templateContent from "../lib/templateContent.js";
import type * as lib_templateMetrics from "../lib/templateMetrics.js";
import type * as lib_templates from "../lib/templates.js";
import type * as lib_ticks from "../lib/ticks.js";
import type * as lib_webhookParse from "../lib/webhookParse.js";
import type * as settings from "../settings.js";
import type * as templates from "../templates.js";
import type * as whatsapp_graph from "../whatsapp/graph.js";
import type * as whatsapp_media from "../whatsapp/media.js";
import type * as whatsapp_send from "../whatsapp/send.js";
import type * as whatsapp_webhook from "../whatsapp/webhook.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "campaigns": typeof campaigns;
  "contacts": typeof contacts;
  "crons": typeof crons;
  "http": typeof http;
  "inbox": typeof inbox;
  "lib/access": typeof lib_access;
  "lib/audience": typeof lib_audience;
  "lib/chat": typeof lib_chat;
  "lib/delivery": typeof lib_delivery;
  "lib/eligibility": typeof lib_eligibility;
  "lib/errors": typeof lib_errors;
  "lib/flowResponse": typeof lib_flowResponse;
  "lib/hash": typeof lib_hash;
  "lib/hooks": typeof lib_hooks;
  "lib/identity": typeof lib_identity;
  "lib/media": typeof lib_media;
  "lib/metaErrors": typeof lib_metaErrors;
  "lib/personalization": typeof lib_personalization;
  "lib/phone": typeof lib_phone;
  "lib/sendGuard": typeof lib_sendGuard;
  "lib/sendOutcome": typeof lib_sendOutcome;
  "lib/signature": typeof lib_signature;
  "lib/status": typeof lib_status;
  "lib/store": typeof lib_store;
  "lib/templateContent": typeof lib_templateContent;
  "lib/templateMetrics": typeof lib_templateMetrics;
  "lib/templates": typeof lib_templates;
  "lib/ticks": typeof lib_ticks;
  "lib/webhookParse": typeof lib_webhookParse;
  "settings": typeof settings;
  "templates": typeof templates;
  "whatsapp/graph": typeof whatsapp_graph;
  "whatsapp/media": typeof whatsapp_media;
  "whatsapp/send": typeof whatsapp_send;
  "whatsapp/webhook": typeof whatsapp_webhook;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
