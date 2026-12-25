import type { DB } from "../../../db/client";
import { mcpDbOf } from "../../../services/mcp/db";
import { systemsInReport } from "../../../services/mcp/group-report";

// The names of the systems each person connected to the group report, keyed by user id.
export async function findGroupReportSystems(db: DB): Promise<Map<number, string[]>> {
  const connected = await mcpDbOf(db).prepare("SELECT system, user_id FROM group_report_connections ORDER BY system").all<{ system: string; user_id: number }>();
  const names = new Map(systemsInReport().map((system) => [system.key, system.name]));
  const held = new Map<number, string[]>();
  for (const { system, user_id: userId } of connected.results) {
    const name = names.get(system);
    if (name) held.set(Number(userId), [...(held.get(Number(userId)) ?? []), name]);
  }
  return held;
}
