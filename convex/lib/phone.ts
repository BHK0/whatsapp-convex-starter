export const isBusinessId = (id: string) => /^bsuid:[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/.test(id);

/** Keep digits only (drops "+", spaces, dashes, brackets, RTL marks...). Arabic-Indic digits are converted. */
export function digitsOnly(input: string | null | undefined): string {
  if (input === null || input === undefined) return "";
  const converted = String(input)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  return converted.replace(/\D+/g, "");
}

/** Accept international input only. Do not guess a country code. */
export function normalizePhone(raw: string | undefined | null) {
  if (!raw || !/^\+?[\d٠-٩۰-۹ ()\-.]+$/.test(raw.trim())) return null;
  const phone = digitsOnly(raw).replace(/^00/, "");
  return /^[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

/** Mask a phone for logs: keep the last 3 digits only. */
export function maskPhone(phone: string): string {
  const d = digitsOnly(phone);
  return d.length <= 3 ? "***" : "*".repeat(d.length - 3) + d.slice(-3);
}
