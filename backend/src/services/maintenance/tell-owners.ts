import { inArray } from "drizzle-orm";
import { getDb, schema, type DB } from "../../db/client";
import type { Env } from "../../types";
import { addHubNotice } from "../hub-notices";
import { mailConfigured, sendMail } from "../mailer";
import { escapeHtml } from "../mcp/html";
import { mcpDbOf } from "../mcp/db";
import { listOwnerIds } from "./owners";
import type { Notice } from "./due-notices";

const PAGE = "/maintenance";

async function ringBell(env: Env, db: DB, notices: Notice[]): Promise<boolean> {
  const ownerIds = listOwnerIds(env);
  if (!ownerIds.length) return false;
  try {
    for (const notice of notices) await addHubNotice(mcpDbOf(db), ownerIds, `Maintenance: ${notice.system}: ${notice.what}`, PAGE);
    return true;
  } catch (error) {
    console.error("[maintenance] the bell did not ring", error);
    return false;
  }
}

// The alarm address is a setting, so somebody is still mailed while the hub's own database is away.
async function findAddresses(env: Env, db: DB): Promise<string[]> {
  const ownerIds = listOwnerIds(env);
  const owners = ownerIds.length
    ? await db.select({ email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, ownerIds)).catch((error) => {
        console.error("[maintenance] owners could not be read", error);
        return [];
      })
    : [];
  return [...new Set([...owners.map((owner) => owner.email), env.HEALTH_ALERT_TO].flatMap((address) => (address ? [address.toLowerCase()] : [])))];
}

async function mailNotices(env: Env, db: DB, notices: Notice[]): Promise<boolean> {
  if (!mailConfigured(env)) return false;
  const origin = (env.HUB_ORIGIN || "https://support.houzscentury.com").replace(/\/+$/, "");
  const text = [...notices.map((notice) => `${notice.system}: ${notice.what}`), `Maintenance page: ${origin}${PAGE}`, `If the hub does not let you sign in, the emergency page can open a system again: ${origin}${PAGE}/emergency`].join("\n\n");
  const subject = `Maintenance: ${notices[0]!.system}${notices.length > 1 ? ` and ${notices.length - 1} more` : ""}`;
  const html = `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>`;
  let isSent = false;
  for (const to of await findAddresses(env, db)) {
    const mailed = await sendMail(env, { to, subject, text, html }).catch((error: unknown) => ({ sent: false as const, reason: String(error) }));
    if (mailed.sent) isSent = true;
    else console.error("[maintenance] reminder not sent", mailed.reason);
  }
  return isSent;
}

// False when it reached nobody.
export async function tellOwners(env: Env, notices: Notice[]): Promise<boolean> {
  const db = getDb(env);
  try {
    const hasRung = await ringBell(env, db, notices);
    const isMailed = await mailNotices(env, db, notices);
    return hasRung || isMailed;
  } finally {
    // The switch lives on between two notices, and a connection left open would too.
    db.$client.end({ timeout: 0 }).catch(() => {});
  }
}
