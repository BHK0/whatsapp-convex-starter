import type { Doc } from "../_generated/dataModel";

export type Audience = Doc<"campaigns">["audience"];

/** Extend this predicate and the schema together. It is checked both at preview
 * and immediately before dispatch, including for scheduled messages. */
export function matchesAudience(contact: Doc<"contacts">, audience: Audience): boolean {
  if (contact.isTest) return false;
  switch (audience.kind) {
    case "all":
      return true;
    case "selected":
      return audience.contactIds?.includes(contact._id) ?? false;
    case "test":
    case "failed":
      // The test allowlist and failed message history are resolved in campaigns.ts.
      return false;
  }
}
