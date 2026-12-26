import { desc } from "drizzle-orm";
import { schema, type DB } from "../../db/client";

export function readLatestReports(db: DB) {
  const reportsTable = schema.healthReports;
  return db
    .selectDistinctOn([reportsTable.systemCode], { systemCode: reportsTable.systemCode, receivedAt: reportsTable.receivedAt, ok: reportsTable.ok, report: reportsTable.report })
    .from(reportsTable)
    .orderBy(reportsTable.systemCode, desc(reportsTable.receivedAt));
}
