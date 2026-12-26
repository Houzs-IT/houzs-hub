// The reporter's own app never lists these: sys routes match reporter_external_id, and this id belongs to no reporter.
export const WALK_IN_REPORTER_ID = "hub:walk-in";
// scripts/import-sheet.mjs gives this id until scripts/bind-reporters.mjs ties the ticket to a real account.
const IMPORTED_REPORTER_PREFIX = "sheet:";
// Reporters the hub itself names: a walk-in, or hub staff reporting a wrong AI answer. They read their ticket here, not in an app.
const HUB_REPORTER_PREFIX = "hub:";
export const hubReporterId = (userId: number): string => `${HUB_REPORTER_PREFIX}user-${userId}`;

export const canReporterSeeTicket = (reporterExternalId: unknown): boolean =>
  ![HUB_REPORTER_PREFIX, IMPORTED_REPORTER_PREFIX].some((prefix) => String(reporterExternalId ?? "").startsWith(prefix));
