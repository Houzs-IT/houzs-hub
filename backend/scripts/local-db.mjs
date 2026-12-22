#!/usr/bin/env node
import { existsSync } from "node:fs";
import EmbeddedPostgres from "embedded-postgres";

const DATABASE_DIR = ".local-db";
const LOCAL_PORT = 54329;

const database = new EmbeddedPostgres({
  databaseDir: DATABASE_DIR,
  port: LOCAL_PORT,
  user: "postgres",
  password: "postgres",
  persistent: true,
  // Windows initdb defaults to WIN1252, which rejects the non-Latin text in the migrations. Supabase is UTF8.
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  onLog: () => {},
});

if (!existsSync(DATABASE_DIR)) await database.initialise();
await database.start();
console.log(`Local Postgres on 127.0.0.1:${LOCAL_PORT}, data in backend/${DATABASE_DIR}. Ctrl+C to stop.`);

process.on("SIGINT", () => {
  database.stop().finally(() => process.exit(0));
});
