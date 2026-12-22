import { nowIso } from "../../services/tickets";

export const MAX_TEXT = 1000;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type Body = Record<string, unknown>;
export type Read<T> = T | string;
export type Split = { systemCode: string; percent: number };

export function text(body: Body, key: string, out: Record<string, unknown>, opts: { required?: string; max?: number } = {}): string | null {
  if (!(key in body)) return null;
  if (typeof body[key] !== "string") return `${key} must be text`;
  const trimmedValue = (body[key] as string).trim();
  if (opts.required && !trimmedValue) return opts.required;
  if (trimmedValue.length > (opts.max ?? MAX_TEXT)) return `${key}: ${opts.max ?? MAX_TEXT} characters at most`;
  out[key] = trimmedValue;
  return null;
}

export type SplitRow = { chargeId: number; systemCode: string; percent: string };
export const chargeOut = <T extends { id: number; amount: string | null }>(charge: T, splits: SplitRow[]) => ({
  ...charge,
  amount: charge.amount === null ? null : Number(charge.amount),
  splits: splits.filter((s) => s.chargeId === charge.id).map((s) => ({ systemCode: s.systemCode, percent: Number(s.percent) })),
});
export const stamp = (c: { get(key: "user"): { name: string } }) => ({ updatedAt: nowIso(), updatedBy: c.get("user").name });

export const lineOut = <T extends { amountMyr: string }>(line: T) => ({ ...line, amountMyr: Number(line.amountMyr) });
