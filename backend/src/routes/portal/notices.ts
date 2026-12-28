import { Hono } from "hono";
import { listHubFeed, listHubNotices, markHubNoticesRead } from "../../services/hub-notices";
import { mcpDbOf } from "../../services/mcp/db";
import type { DevApp } from "../../types";
import { listTicketNotifications, readPaging } from "./notifications";

// Everyone signed in reads and clears their own.
const notices = new Hono<DevApp>();

notices.get("/", async (c) => c.json(await listHubNotices(mcpDbOf(c.get("db")), c.get("user").id)));

const NOTHING = { rows: [], total: 0, isCapped: false };

// The Notifications page: hub notices and, for those who can open tickets, ticket activity, as one list by date.
// The tabs Tickets, Comments and Done / Closed hold ticket activity only; "hub" holds hub notices only.
notices.get("/feed", async (c) => {
  const db = c.get("db");
  const me = c.get("user");
  const query = c.req.query();
  const { page, pageSize } = readPaging(query);
  const isUnreadOnly = query.unread === "1";
  // ponytail: reads every row up to this page from both tables to sort them together, switch to one UNION query if people page deep.
  const upTo = page * pageSize;
  const [ticketPart, hubPart] = await Promise.all([
    me.perms.includes("it") && query.filter !== "hub" ? listTicketNotifications(db, me, query.filter, isUnreadOnly, upTo) : NOTHING,
    !query.filter || query.filter === "hub" ? listHubFeed(mcpDbOf(db), me.id, isUnreadOnly, upTo) : NOTHING,
  ]);
  // Each part keeps its own order (ticket activity by id, as on the bell), so a page never repeats or skips a row.
  const tickets = [...ticketPart.rows];
  const hubNotices = [...hubPart.rows];
  const newestFirst: (typeof tickets[number] | typeof hubNotices[number])[] = [];
  while (newestFirst.length < upTo && (tickets.length || hubNotices.length)) {
    const isTicketNext = !hubNotices.length || (tickets.length > 0 && Date.parse(tickets[0]!.created_at) >= Date.parse(hubNotices[0]!.created_at));
    newestFirst.push((isTicketNext ? tickets : hubNotices).shift()!);
  }
  return c.json({ notifications: newestFirst.slice(upTo - pageSize), total: ticketPart.total + hubPart.total, total_capped: ticketPart.isCapped, page, page_size: pageSize });
});

notices.post("/read", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { id?: unknown };
  const noticeId = body.id === undefined ? null : Number(body.id);
  if (noticeId !== null && !Number.isInteger(noticeId)) return c.json({ error: "Notification not found" }, 404);
  await markHubNoticesRead(mcpDbOf(c.get("db")), c.get("user").id, noticeId);
  return c.json({ ok: true });
});

export default notices;
