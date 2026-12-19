import type { Doc } from "../_generated/dataModel";
import { stableHash } from "./hash";
import { personalize, exampleContact } from "./templates";

export function renderPlan(t: Doc<"templates">, name: string, contact: Doc<"contacts"> | null, sample = false) {
  const data = sample ? exampleContact(t) : contact;
  const shown = personalize(t, name, data);
  return { ...shown, data, hash: stableHash(JSON.stringify([name, shown.values, shown.urls])) };
}
