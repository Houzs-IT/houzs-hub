// `?` placeholders become $1, $2; values are always sent as parameters.
// A new postgres client opens its own Hyperdrive connection, so share one per request via mcpDbOf(db).
import postgres from "postgres";
import type { DB } from "../../db/client";
import type { Env } from "../../types";

export type Stmt = {
  bind: (...values: unknown[]) => Stmt;
  first: <T = Record<string, unknown>>() => Promise<T | null>;
  all: <T = Record<string, unknown>>() => Promise<{ results: T[] }>;
  run: () => Promise<{ count: number }>;
};
export type McpDb = { prepare: (text: string) => Stmt };

export function toPg(text: string): string {
  let placeholderCount = 0;
  return text.replace(/\?/g, () => `$${++placeholderCount}`);
}

export function mcpDb(env: Env): McpDb {
  return mcpDbFrom(postgres(env.HYPERDRIVE.connectionString, { max: 2, fetch_types: false }));
}

export function mcpDbOf(db: DB): McpDb {
  return mcpDbFrom(db.$client);
}

export function mcpDbFrom(sql: Pick<postgres.Sql, "unsafe">): McpDb {
  return {
    prepare(text: string): Stmt {
      let params: unknown[] = [];
      const exec = () => sql.unsafe(toPg(text), params as never[]);
      const stmt: Stmt = {
        bind: (...values) => {
          params = values;
          return stmt;
        },
        first: async <T,>() => ((await exec())[0] as T | undefined) ?? null,
        all: async <T,>() => ({ results: [...(await exec())] as T[] }),
        run: async () => ({ count: (await exec()).count }),
      };
      return stmt;
    },
  };
}
