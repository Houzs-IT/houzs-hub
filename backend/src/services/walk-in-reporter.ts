// The reporter's own app never lists these: sys routes match reporter_external_id, and this id belongs to no reporter.
export const WALK_IN_REPORTER_ID = "hub:walk-in";
// scripts/import-sheet.mjs gives this id until scripts/bind-reporters.mjs ties the ticket to a real account.
const IMPORTED_REPORTER_PREFIX = "sheet:";

export const canReporterSeeTicket = (reporterExternalId: unknown): boolean =>
  reporterExternalId !== WALK_IN_REPORTER_ID && !String(reporterExternalId ?? "").startsWith(IMPORTED_REPORTER_PREFIX);
