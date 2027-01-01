// The 2990s company works inside the Houzs ERP: the same program and database, so its waits are the Houzs ERP's.
const SAME_PROGRAM: Record<string, string> = { "2990": "HC" };
export const programOf = (systemCode: string) => SAME_PROGRAM[systemCode] ?? systemCode;
