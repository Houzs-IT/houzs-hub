import { existsSync } from "node:fs";
import { spawn } from "node:child_process";

const env = { ...process.env };
if (existsSync("backend/.env")) process.loadEnvFile("backend/.env");
const databaseUrl = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : null;

// A Supabase DATABASE_URL means LIVE data: use the transaction pooler (6543), since wrangler dev keeps a client per request.
if (databaseUrl?.hostname.endsWith("supabase.com")) {
  databaseUrl.port = "6543";
  env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = databaseUrl.toString();
  console.log("\n  Local dev is on the LIVE database. No deletes or test submits.\n");
}

spawn("npm --prefix backend run dev", { stdio: "inherit", env, shell: true });
spawn("npm --prefix frontend run dev", { stdio: "inherit", shell: true });
