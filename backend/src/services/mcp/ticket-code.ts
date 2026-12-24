const CODE_SHAPE = /^([A-Z0-9]{1,12})-(\d{1,8})$/;
const toCapitals = (raw: unknown): string => String(raw ?? "").replace(/\s+/g, " ").trim().toUpperCase();

export const isTicketCode = (raw: unknown): boolean => CODE_SHAPE.test(toCapitals(raw));

// Codes are stored in capitals with at least four digits (HC-0042); people write hc-42. Anything else is only put in
// capitals: a guess could open a different ticket.
export function cleanTicketCode(raw: unknown): string {
  const code = toCapitals(raw);
  const match = CODE_SHAPE.exec(code);
  return match ? `${match[1]}-${match[2].padStart(4, "0")}` : code;
}

export const describeNoTicket = (code: string): string => `No ticket ${code} that you can see in the hub. Check the code, or use search with a few words from the ticket.`;
