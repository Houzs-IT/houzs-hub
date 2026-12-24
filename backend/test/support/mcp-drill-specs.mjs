// One drill per action the connector may propose: how to make its test record, a change that should work, what somebody
// else might do to the record meanwhile, and the same change as the hub's own screen would send it.
import { PEOPLE } from "./mcp-live-hub.mjs";

const HOUR = 3_600_000;
const MALAYSIA_OFFSET = 8 * HOUR;
const nowIso = () => new Date().toISOString();
let counter = 100;
export const nextNumber = () => (counter += 1);

// Ten in the morning in Malaysia, some days ahead.
export const meetingTime = (daysAhead, hour = 10) => {
  const today = Math.floor((Date.now() + MALAYSIA_OFFSET) / (24 * HOUR)) * 24 * HOUR - MALAYSIA_OFFSET;
  return new Date(today + daysAhead * 24 * HOUR + hour * HOUR).toISOString();
};

export async function makeTicket(sql, { status = "open", assigneeId = null } = {}) {
  const code = `ZZ-${String(nextNumber()).padStart(4, "0")}`;
  const at = nowIso();
  const [row] = await sql`INSERT INTO tickets (code, system_code, type, priority, status, title, description, reporter_external_id, reporter_name, assignee_id, last_public_activity_at, last_public_actor, created_at, updated_at)
    VALUES (${code}, 'ZZ', 'bug', 'medium', ${status}, ${`ZZTEST ticket ${code}`}, 'ZZTEST', 'zztest', 'ZZTEST Reporter', ${assigneeId}, ${at}, 'reporter', ${at}, ${at}) RETURNING id, code`;
  return row;
}

export async function makeRoom(sql, { active = true, maxHours = 0, advanceDays = 0, openDays = [0, 1, 2, 3, 4, 5, 6] } = {}) {
  const [row] = await sql`INSERT INTO meeting_rooms (name, seats, open_days, open_from, open_to, max_hours, advance_days, active)
    VALUES (${`ZZTEST Room ${nextNumber()}`}, 6, ${openDays}, 8, 20, ${maxHours}, ${advanceDays}, ${active}) RETURNING id, name`;
  return row;
}

export async function makeMeeting(sql, { organizer = "admin", roomId = null, start = meetingTime(3), end = meetingTime(3, 11), status = "scheduled" } = {}) {
  const key = `IT:${PEOPLE[organizer][0]}`;
  await sql`INSERT INTO meeting_people (system_code, external_id, person_key, name, active) VALUES ('IT', ${String(PEOPLE[organizer][0])}, ${key}, ${PEOPLE[organizer][1]}, true) ON CONFLICT DO NOTHING`;
  const [row] = await sql`INSERT INTO meetings (title, starts_at, ends_at, room_id, organizer, booked_by, video_type, video_url, status, created_in)
    VALUES (${`ZZTEST meeting ${nextNumber()}`}, ${start}, ${end}, ${roomId}, ${key}, ${key}, 'link', 'https://meet.example/zztest', ${status}, 'IT') RETURNING id`;
  await sql`INSERT INTO meeting_attendees (meeting_id, person_key) VALUES (${row.id}, ${key})`;
  return row;
}

const stamped = () => [nowIso(), nowIso(), "ZZTEST"];
export const make = {
  async account(sql) {
    const [created, updated, by] = stamped();
    const [row] = await sql`INSERT INTO accounts (name, created_at, updated_at, updated_by) VALUES (${`ZZTEST account ${nextNumber()}`}, ${created}, ${updated}, ${by}) RETURNING id`;
    return row;
  },
  async healthTarget(sql) {
    const [created, updated, by] = stamped();
    const [row] = await sql`INSERT INTO health_targets (name, check_url, created_at, updated_at, updated_by) VALUES (${`ZZTEST target ${nextNumber()}`}, 'https://zztest.example/health', ${created}, ${updated}, ${by}) RETURNING id`;
    return row;
  },
  async line(sql) {
    const [created, updated, by] = stamped();
    const [row] = await sql`INSERT INTO statement_lines (txn_date, amount_myr, description, created_at, updated_at, updated_by) VALUES ('2026-12-01', 10, ${`ZZTEST line ${nextNumber()}`}, ${created}, ${updated}, ${by}) RETURNING id`;
    return row;
  },
  async charge(sql) {
    const [created, updated, by] = stamped();
    const [row] = await sql`INSERT INTO charges (vendor, amount, currency, notes, created_at, updated_at, updated_by) VALUES (${`ZZTEST vendor ${nextNumber()}`}, 10, 'USD', 'ZZTEST', ${created}, ${updated}, ${by}) RETURNING id`;
    return row;
  },
  async card(sql) {
    const [created, updated, by] = stamped();
    const [row] = await sql`INSERT INTO cards (nickname, created_at, updated_at, updated_by) VALUES (${`ZZTEST card ${nextNumber()}`}, ${created}, ${updated}, ${by}) RETURNING id`;
    return row;
  },
  async invoice(sql) {
    const [created, updated, by] = stamped();
    const [row] = await sql`INSERT INTO invoices (vendor, invoice_no, invoice_date, total, currency, notes, created_at, updated_at, updated_by) VALUES ('ZZTEST vendor', ${`ZZTEST-${nextNumber()}`}, '2026-12-01', 10, 'USD', 'ZZTEST', ${created}, ${updated}, ${by}) RETURNING id`;
    return row;
  },
  async ref(sql) {
    const ref = `zztest-ref-${nextNumber()}`;
    await sql`INSERT INTO project_refs (ref, vendor, name, updated_at) VALUES (${ref}, 'ZZTEST', 'ZZTEST ref', ${nowIso()})`;
    return { ref };
  },
  async workspace(sql) {
    const id = `zztest-ws-${nextNumber()}`;
    await sql`INSERT INTO vendor_workspaces (vendor, workspace_id, name, updated_at) VALUES ('ZZTEST', ${id}, 'ZZTEST workspace', ${nowIso()})`;
    return { id };
  },
  async link(sql) {
    const key = `IT:${PEOPLE.admin[0]}`;
    const [row] = await sql`INSERT INTO meeting_links (code, name, room_ids, length_min, days, from_hour, to_hour, host_keys, created_in, created_by) VALUES (${`zztest-${nextNumber()}`}, 'ZZTEST link', '{}', 60, '{1,2,3,4,5}', 9, 18, '{}', 'IT', ${key}) RETURNING id`;
    return row;
  },
  async comment(sql) {
    const ticket = await makeTicket(sql);
    const [row] = await sql`INSERT INTO ticket_events (ticket_id, kind, visibility, author_kind, author_name, user_id, body, created_at) VALUES (${ticket.id}, 'comment', 'internal', 'developer', 'ZZTEST', ${PEOPLE.admin[0]}, 'ZZTEST first', ${nowIso()}) RETURNING id`;
    return { code: ticket.code, id: row.id };
  },
  async user(sql) {
    const [row] = await sql`INSERT INTO users (name, username, password_hash, active, created_at) VALUES ('ZZTEST Someone', ${`zztest-u${nextNumber()}`}, 'x', 1, ${nowIso()}) RETURNING id`;
    return row;
  },
};

const byId = (record) => String(record.id);
const ticketDrill = (changes) => ({
  make: (sql) => makeTicket(sql), target: (record) => record.code, changes: () => changes,
  gone: (sql, record) => sql`DELETE FROM tickets WHERE id = ${record.id}`,
  touched: (sql, record) => sql`UPDATE tickets SET status = 'testing', assignee_id = ${PEOPLE.other[0]} WHERE id = ${record.id}`,
  unknown: "ZZ-9999",
});
const meetingDrill = (changes, target = byId) => ({
  // Two test meetings at one time would clash, so the last one goes first.
  make: async (sql) => {
    await sql`DELETE FROM meetings`;
    return makeMeeting(sql);
  },
  target, changes: () => changes,
  gone: (sql, record) => sql`UPDATE meetings SET status = 'cancelled' WHERE id = ${record.id}`,
  touched: (sql, record) => sql`UPDATE meetings SET starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' WHERE id = ${record.id}`,
});
const rowDrill = (maker, table, column, changes) => ({
  make: maker, target: byId, changes: () => (typeof changes === "function" ? changes() : changes),
  gone: (sql, record) => sql`DELETE FROM ${sql(table)} WHERE id = ${record.id}`,
  touched: (sql, record) => sql`UPDATE ${sql(table)} SET ${sql(column)} = 'ZZTEST changed by someone else' WHERE id = ${record.id}`,
});
const createDrill = (changes) => ({ make: async () => ({}), target: () => undefined, changes });

const ROOM = { name: "ZZTEST Renamed", location: "ZZTEST HQ", address: "", floor: "", seats: 8, equipment: [], days: [1, 2, 3, 4, 5], openFrom: 9, openTo: 18, closures: [], color: "#0b8043", bufferMin: 0, maxHours: 0, advanceDays: 0, active: true };

const INVOICE = { invoiceNo: "ZZTEST-NEW", invoiceDate: "2026-12-03", vendor: "ZZTEST vendor", currency: "USD", total: 12, billTo: "", notes: "ZZTEST renamed", periodFrom: null, periodTo: null, statementLineId: null, chargeId: null, lines: [{ description: "ZZTEST seat", projectRef: "", amount: 12, kind: "charge" }] };

export const DRILLS = {
  tickets_create: createDrill(() => ({ system_code: "ZZ", title: "ZZTEST printer offline", type: "bug", priority: "medium", reporter_name: "ZZTEST Reporter" })),
  tickets_pickup: ticketDrill(undefined),
  tickets_update: ticketDrill({ status: "in_progress" }),
  tickets_reorder: { make: async (sql) => ({ codes: [(await makeTicket(sql)).code, (await makeTicket(sql)).code] }), target: () => undefined, changes: (record) => ({ codes: record.codes }) },
  tickets_comment_add: ticketDrill({ body: "ZZTEST note", visibility: "internal", status: "resolved" }),
  tickets_comment_edit: { ...rowDrill(make.comment, "ticket_events", "body", { body: "ZZTEST second" }), target: (record) => ({ code: record.code, id: record.id }), unknown: { code: "ZZ-9999", id: 999999 } },
  notifications_read: { ...createDrill(() => ({})), silent: true },
  account_update: { ...createDrill(() => ({ name: `ZZTEST Alice ${nextNumber()}` })), userTable: true },
  users_update: { ...rowDrill(make.user, "users", "name", { name: "ZZTEST Renamed" }), userTable: true },
  health_check_now: { ...createDrill(() => ({})) },
  health_target_create: createDrill(() => ({ name: "ZZTEST site", checkUrl: "https://zztest.example/health" })),
  health_target_update: rowDrill(make.healthTarget, "health_targets", "name", { name: "ZZTEST renamed" }),
  accounts_create: createDrill(() => ({ name: "ZZTEST account" })),
  accounts_update: rowDrill(make.account, "accounts", "name", { name: "ZZTEST renamed" }),
  billing_line_create: createDrill(() => ({ txnDate: "2026-12-02", amountMyr: 12.5, description: "ZZTEST" })),
  billing_lines_bulk: createDrill(() => ({ lines: [{ txnDate: "2026-12-02", amountMyr: 12.5, description: "ZZTEST" }] })),
  billing_line_update: rowDrill(make.line, "statement_lines", "description", { description: "ZZTEST renamed" }),
  billing_charge_create: createDrill(() => ({ vendor: "ZZTEST vendor", amount: 5, currency: "USD" })),
  billing_charge_update: rowDrill(make.charge, "charges", "notes", { notes: "ZZTEST renamed" }),
  billing_card_create: createDrill(() => ({ nickname: `ZZTEST card ${nextNumber()}` })),
  billing_card_update: rowDrill(make.card, "cards", "nickname", () => ({ nickname: `ZZTEST renamed ${nextNumber()}` })),
  billing_usage_refresh: { ...createDrill(() => ({})), needsSetup: true },
  billing_workspace_update: { make: make.workspace, target: () => undefined, changes: (record) => ({ vendor: "ZZTEST", workspaceId: record.id, systemCode: "HC" }) },
  billing_invoice_create: createDrill(() => ({ invoiceNo: `ZZTEST-${nextNumber()}`, invoiceDate: "2026-12-02", vendor: "ZZTEST vendor", currency: "USD", total: 10, lines: [{ description: "ZZTEST seat", amount: 10, kind: "charge" }] })),
  billing_invoice_update: rowDrill(make.invoice, "invoices", "notes", () => ({ ...INVOICE, invoiceNo: `ZZTEST-NEW-${nextNumber()}` })),
  billing_ref_update: {
    make: make.ref, target: (record) => record.ref, changes: () => ({ name: "ZZTEST renamed" }), unknown: "zztest-none",
    gone: (sql, record) => sql`DELETE FROM project_refs WHERE ref = ${record.ref}`,
    touched: (sql, record) => sql`UPDATE project_refs SET name = 'ZZTEST changed by someone else' WHERE ref = ${record.ref}`,
  },
  meetings_create: createDrill(() => ({ title: "ZZTEST booking", start: meetingTime(40 + nextNumber()), end: meetingTime(40 + counter, 11), videoType: "link", videoUrl: "https://meet.example/zztest" })),
  meetings_update: meetingDrill({ title: "ZZTEST renamed" }),
  meetings_cancel: meetingDrill({}),
  meetings_start_end: { ...meetingDrill(undefined, (record) => ({ id: record.id, act: "start" })), unknown: { id: 999999, act: "start" } },
  meetings_meet_link: { ...createDrill(() => ({})), needsSetup: true },
  meetings_notifications_read: { ...createDrill(() => ({})), silent: true },
  meetings_link_create: createDrill(() => ({ name: "ZZTEST link" })),
  meetings_link_update: {
    ...rowDrill(make.link, "meeting_links", "name", { active: false }),
    touched: (sql, record) => sql`UPDATE meeting_links SET active = false WHERE id = ${record.id}`,
  },
  rooms_create: createDrill(() => ({ name: `ZZTEST Room ${nextNumber()}`, seats: 4 })),
  rooms_update: { ...rowDrill((sql) => makeRoom(sql), "meeting_rooms", "location", ROOM) },
};
