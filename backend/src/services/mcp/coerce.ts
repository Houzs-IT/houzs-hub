export const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const isRealDate = (value: string): boolean => {
  const midnight = new Date(`${value}T00:00:00Z`);
  return YMD.test(value) && !Number.isNaN(midnight.getTime()) && midnight.toISOString().startsWith(value);
};
export type UnknownRecord = Record<string, unknown>;

export const num = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
export const asRecord = (value: unknown): UnknownRecord => (value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : {});
export const asRecordList = (value: unknown): UnknownRecord[] => (Array.isArray(value) ? (value as unknown[]).map(asRecord) : []);
export const asText = (value: unknown): string => (value === undefined || value === null ? "" : String(value));
