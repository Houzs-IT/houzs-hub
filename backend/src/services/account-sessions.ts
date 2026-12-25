import { sql } from "drizzle-orm";
import { schema, type DB } from "../db/client";

export const NEXT_SESSION_VERSION = sql`${schema.users.sessionVersion} + 1`;

// Disconnects every AI app signed in as this person, half-finished connections included. Same steps in scripts/set-password.mjs.
export async function endAiConnections(db: Pick<DB, "execute">, userId: number): Promise<number> {
  await db.execute(sql`DELETE FROM mcp_oauth_codes WHERE user_id = ${userId}`);
  const ended = await db.execute(sql`UPDATE mcp_tokens SET revoked_at = now() WHERE user_id = ${userId} AND revoked_at IS NULL RETURNING id`);
  return ended.length;
}
