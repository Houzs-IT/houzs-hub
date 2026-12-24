import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Env } from "../types";
import * as schema from "./schema";

// A Worker cannot keep a socket across requests; Hyperdrive pools. fetch_types is off: it costs a round trip per connection.
export function getDb(env: Env) {
  const client = postgres(env.HYPERDRIVE.connectionString, { max: 5, fetch_types: false });
  return drizzle(client, { schema });
}

export type DB = ReturnType<typeof getDb>;
// The database or a transaction on it.
export type DbOrTransaction = Pick<DB, "select" | "insert" | "update" | "execute">;
export { schema };
