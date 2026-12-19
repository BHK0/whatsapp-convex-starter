// Arabic number agreement for counted nouns, with western digits.
// 1 -> "<one>", 2 -> "<two>", 3..10 -> "N <few>", 11+ (and 0) -> "N <many>".
export function counted(n: number, forms: { one: string; two: string; few: string; many: string }): string {
  if (n === 1) return forms.one;
  if (n === 2) return forms.two;
  const mod = n % 100;
  if (mod >= 3 && mod <= 10) return `${n} ${forms.few}`;
  return `${n} ${forms.many}`;
}

export const contactsText = (n: number) => counted(n, { one: "مستلم واحد", two: "مستلمان", few: "مستلمين", many: "مستلمًا" });
export const hoursText = (n: number) => counted(n, { one: "ساعة واحدة", two: "ساعتان", few: "ساعات", many: "ساعة" });
export const messagesText = (n: number) => counted(n, { one: "رسالة واحدة", two: "رسالتان", few: "رسائل", many: "رسالة" });
export const campaignsText = (n: number) => counted(n, { one: "حملة واحدة", two: "حملتان", few: "حملات", many: "حملة" });
