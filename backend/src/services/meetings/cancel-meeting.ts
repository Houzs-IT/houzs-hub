import { sql } from "drizzle-orm";
import type { DB } from "../../db/client";
import type { Env } from "../../types";
import { NOT_CANCELLED, fmtDay, fmtTime, history, nameOf, notify, rows, type Exec, type MeetingRow } from "./";
import { mailCancelled } from "./meeting-mail";

type CancelledBy = { kind: "staff"; actor: string } | { kind: "guest" };

async function isLinkTellingSomeone(db: Exec, linkId: number | null): Promise<boolean> {
  if (linkId === null) return true;
  const [link] = await rows<{ host_count: number }>(db, sql`SELECT cardinality(host_keys) AS host_count FROM meeting_links WHERE id = ${linkId}`);
  return !link || link.host_count > 0;
}

export async function cancelMeeting(
  env: Env,
  db: DB,
  input: { meeting: MeetingRow & { people?: string[] }; ids: number[]; by: CancelledBy },
): Promise<boolean> {
  const { meeting, ids, by } = input;
  const startLabel = `${fmtDay(meeting.starts_at.getTime())} ${fmtTime(meeting.starts_at.getTime())}`;
  const insiders = [meeting.organizer, ...(meeting.people ?? [])];

  const isCancelledNow = await db.transaction(async (tx) => {
    if (by.kind === "guest") {
      // Two cancel clicks can both pass the caller's SELECT; only the one whose UPDATE lands writes history and notices.
      const cancelled = await rows<{ id: number }>(tx, sql`UPDATE meetings SET status = 'cancelled', updated_at = now() WHERE id IN ${ids} AND ${NOT_CANCELLED} RETURNING id`);
      if (!cancelled.length) return false;
      await history(tx, meeting.id, "guest", "the guest cancelled it");
      if (await isLinkTellingSomeone(tx, meeting.link_id)) await notify(tx, [meeting.organizer], `Guest ${meeting.guest?.name ?? ""} cancelled ${startLabel}.`, meeting.id);
      return true;
    }
    await tx.execute(sql`UPDATE meetings SET status = 'cancelled', updated_at = now() WHERE id IN ${ids}`);
    await history(tx, meeting.id, by.actor, ids.length > 1 ? `cancelled it and ${ids.length - 1} later ${ids.length === 2 ? "meeting" : "meetings"}` : "cancelled it");
    const laterIds = ids.filter((id) => id !== meeting.id);
    if (laterIds.length) {
      await tx.execute(sql`INSERT INTO meeting_history (meeting_id, who, text)
        SELECT id, ${by.actor}, ${`cancelled it with the series from ${startLabel}`} FROM meetings WHERE id IN ${laterIds}`);
    }
    const actorName = await nameOf(tx, by.actor);
    await notify(tx, insiders.filter((person) => person !== by.actor), `${actorName} cancelled ${meeting.title} (${startLabel})${ids.length > 1 ? " and the later meetings in the series" : ""}.`, meeting.id);
    return true;
  });
  if (!isCancelledNow) return false;

  if (by.kind === "guest") {
    if (await isLinkTellingSomeone(db, meeting.link_id)) await mailCancelled(env, db, meeting.id, [meeting.organizer], `Guest ${meeting.guest?.name ?? ""}`.trim(), null, []);
  } else await mailCancelled(env, db, meeting.id, insiders.filter((person) => person !== by.actor), await nameOf(db, by.actor), meeting.guest?.email ?? null, meeting.guest_emails);
  return true;
}
