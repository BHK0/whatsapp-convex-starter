import { ConvexError } from "convex/values";

/** Every error shown to a user is a ConvexError whose data is an Arabic string. */
export function userError(message: string): ConvexError<string> {
  return new ConvexError(message);
}
