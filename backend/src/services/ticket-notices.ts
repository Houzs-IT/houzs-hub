import { eq } from "drizzle-orm";
import { schema, type DB } from "../db/client";
import type { User } from "../db/schema";
import type { AuditEntry } from "./audit";
import { addHubNotice } from "./hub-notices";
import { mcpDbOf } from "./mcp/db";
import { findUsersWith } from "./users-with-perm";

type Holder = { assigneeId: number | null; assignee: string | null };

const PRIORITY_WORDS = { high: "High", medium: "Medium", low: "Low" } as const;

// The new assignee hears of it, and so does the one it was taken from, unless either did it themselves. Never fails the save.
export async function tellAssignment(db: DB, actor: Pick<User, "id" | "name">, code: string, auditEntries: AuditEntry[]): Promise<void> {
  const change = auditEntries.find((entry) => entry.action === "assign");
  if (!change) return;
  try {
    const { assigneeId: newId, assignee: newName } = change.after as Holder;
    const { assigneeId: previousId } = change.before as Holder;
    const [[ticket], canOpen] = await Promise.all([
      db.select({ title: schema.tickets.title, priority: schema.tickets.priority }).from(schema.tickets).where(eq(schema.tickets.code, code)),
      findUsersWith(db, "it"),
    ]);
    const tell = async (userId: number | null, text: string) => {
      if (userId && userId !== actor.id && canOpen.includes(userId)) await addHubNotice(mcpDbOf(db), [userId], text, `/tickets/${code}`);
    };
    if (!ticket) return;
    await tell(newId, `${code} is yours now: "${ticket.title}". ${PRIORITY_WORDS[ticket.priority]} priority. Given to you by ${actor.name}.`);
    await tell(previousId, newId ? `${code} was given to ${newName}.` : `${code} is not yours any more. Nobody has it now.`);
  } catch (error) {
    console.error("[ticket-notices]", code, error);
  }
}
