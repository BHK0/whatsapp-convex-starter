/** Flow fields are untrusted. Display as text and keep the correlation token separate. */
export function flowResponse(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 32000) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || Array.isArray(obj) || typeof obj !== "object") return null;
    const { flow_token, ...answers } = obj;
    const lines = Object.entries(answers).slice(0, 50).map(([k,v]) => {
      const value = typeof v === "string" ? v : JSON.stringify(v);
      return k + " — " + value;
    });
    return { body: ["رد على نموذج", ...lines].join("\n").slice(0, 4096), token: typeof flow_token === "string" ? flow_token : undefined, answers: JSON.stringify(answers) };
  } catch {
    return null;
  }
}
