// Pure classification of a Cloud API send attempt. Only a definite rejection by Meta
// (4xx with an error object) is "rejected"; anything we cannot be sure about is "uncertain".
export type SendOutcome =
  | { outcome: "accepted"; waMessageId: string; sendState?: string; userId?: string }
  | { outcome: "rejected"; code: string; message: string }
  | { outcome: "uncertain"; code: string; message: string };

export function classifySendResponse(r: { threw: true } | { threw: false; httpStatus: number; json: unknown }): SendOutcome {
  if (r.threw) return { outcome: "uncertain", code: "network", message: "network error or timeout" };
  const json = (r.json ?? null) as { contacts?: { user_id?: unknown }[]; messages?: { id?: unknown; message_status?: unknown }[]; error?: Record<string, unknown> } | null;
  const status = r.httpStatus;
  if (status >= 200 && status < 300) {
    const id = json?.messages?.[0]?.id;
    if (typeof id === "string" && id.length > 0) {
      const st = json?.messages?.[0]?.message_status;
      const userId = json?.contacts?.[0]?.user_id;
      return { outcome: "accepted", waMessageId: id, ...(typeof userId === "string" ? { userId } : {}), sendState: typeof st === "string" ? st : undefined };
    }
    return { outcome: "uncertain", code: "uncertain", message: `HTTP ${status} without a message id` };
  }
  if (status >= 400 && status < 500 && json && typeof json.error === "object" && json.error !== null) {
    const e = json.error;
    const code = e.code !== undefined && e.code !== null ? String(e.code) : `http_${status}`;
    const message = String(e.error_user_msg ?? (e.error_data as { details?: unknown } | undefined)?.details ?? e.message ?? `HTTP ${status}`).slice(0, 500);
    return { outcome: "rejected", code, message };
  }
  return { outcome: "uncertain", code: status >= 500 ? `http_${status}` : "uncertain", message: `HTTP ${status}` };
}
