// The hub writes meeting emails into meeting_mail; the ERP the meeting was made in claims and sends them via its Mail Center.
// A claim with no report is offered again after 10 minutes, at most 5 tries.
import { sql } from "drizzle-orm";
import type { DB } from "../../db/client";
import type { Env } from "../../types";
import { notify, rows } from "./";

type Exec = Pick<DB, "execute">;

export type Person = { key: string; name: string; email: string | null; system: string; company: string; department: string };
export type MailMeeting = {
  id: number;
  system: string;
  title: string;
  start: number;
  end: number;
  organizer: string;
  people: string[];
  notes: string;
  videoType: string;
  videoUrl: string;
  room: { name: string; floor: string; location: string; address: string; seats: number } | null;
  guestEmails: string[];
};
type Rendered = { subject: string; html: string; text: string };
type Mail = Rendered & { from: string; via: string };

const TZ = "Asia/Kuala_Lumpur";
const day = (epochMs: number) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(epochMs);
const shortDay = (epochMs: number) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" }).format(epochMs);
const time = (epochMs: number) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(epochMs);
const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function senderFor(env: Env, system: string): string {
  try {
    const senderBySystem = JSON.parse(env.MEETING_MAIL_FROM_BY_SYSTEM ?? "{}") as Record<string, string>;
    if (senderBySystem[system]) return senderBySystem[system];
  } catch {
    // fall through
  }
  return env.MEETING_MAIL_FROM ?? "";
}
const brandOf = (from: string) => from.replace(/\s*<[^>]*>\s*$/, "").trim() || "Meetings";

export type Brand = { name: string; logo: { url: string; width: number; height: number } | null; assetBase: string };
// PNG (Gmail and Outlook do not show SVG), sized at half the file's pixels so the logo stays sharp on phones.
const LOGOS: Record<string, { file: string; width: number; height: number }> = {
  HC: { file: "hc.png", width: 137, height: 40 },
  IT: { file: "hc.png", width: 137, height: 40 },
  HR: { file: "hc.png", width: 137, height: 40 },
  HK: { file: "hk.png", width: 115, height: 48 },
  CARRES: { file: "carres.png", width: 181, height: 32 },
  CONTS: { file: "conts.png", width: 68, height: 56 },
};
export function brandFor(env: Env, system: string): Brand {
  const logo = LOGOS[system] ?? LOGOS.HC!;
  const base = (env.MEETING_LOGO_BASE ?? "https://support.houzscentury.com/mail").replace(/\/+$/, "");
  return { name: brandOf(senderFor(env, system)), logo: { url: `${base}/${logo.file}`, width: logo.width, height: logo.height }, assetBase: base };
}

export async function peopleByKey(db: Exec, keys: string[]): Promise<Map<string, Person>> {
  const people = new Map<string, Person>();
  const uniqueKeys = [...new Set(keys.filter(Boolean))];
  if (!uniqueKeys.length) return people;
  const personRows = await rows<{ person_key: string; name: string; email: string | null; system_code: string; company: string; department: string }>(
    db,
    sql`SELECT DISTINCT ON (person_key) person_key, name, email, system_code, company, department FROM meeting_people WHERE person_key IN ${uniqueKeys} ORDER BY person_key, synced_at DESC`,
  );
  for (const person of personRows) people.set(person.person_key, { key: person.person_key, name: person.name, email: person.email || (person.person_key.includes("@") ? person.person_key : null), system: person.system_code, company: person.company, department: person.department });
  for (const personKey of uniqueKeys) if (!people.has(personKey)) people.set(personKey, { key: personKey, name: personKey, email: personKey.includes("@") ? personKey : null, system: "", company: "", department: "" });
  return people;
}

function erpUrl(env: Env, system: string): string | null {
  try {
    const urlBySystem = JSON.parse(env.MEETING_ERP_URLS ?? "{}") as Record<string, string>;
    return urlBySystem[system] ? `${urlBySystem[system].replace(/\/+$/, "")}/meetings` : null;
  } catch {
    return null;
  }
}

type Row = [string, string];
const rowsTable = (rows: Row[]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:15px;line-height:1.6">${rows
    .map(([label, value]) => `<tr><td style="width:96px;color:#5b655f;vertical-align:top;padding:2px 0">${esc(label)}</td><td style="padding:2px 0">${value}</td></tr>`)
    .join("")}</table>`;
const cardTop = (brand: Brand, bar = "#0f5c4c") => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:20px 12px;background:#f2f3f1">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #dfe3dc;border-radius:10px;font-family:Arial,Helvetica,sans-serif;color:#1d2420">
<tr><td style="padding:18px 24px;border-bottom:3px solid ${bar};font-size:13px;color:#5b655f;letter-spacing:.06em;text-transform:uppercase">${
  brand.logo
    ? `<img src="${esc(brand.logo.url)}" width="${brand.logo.width}" height="${brand.logo.height}" alt="${esc(brand.name)}" style="display:block;border:0;height:${brand.logo.height}px;width:${brand.logo.width}px">`
    : esc(brand.name)
}</td></tr>`;
const cardFoot = (foot: string) => `<tr><td style="padding:14px 24px;border-top:1px solid #eceee9;font-size:12px;color:#7a837d">${esc(foot)}</td></tr>
</table></body></html>`;
function shell(options: { brand: Brand; bar?: string; heading: string; rows: Row[]; button?: { label: string; url: string }; foot: string }): string {
  return `${cardTop(options.brand, options.bar)}
<tr><td style="padding:22px 24px 6px;font-size:20px;font-weight:bold;line-height:1.3">${esc(options.heading)}</td></tr>
<tr><td style="padding:6px 24px 16px">${rowsTable(options.rows)}</td></tr>
${options.button ? `<tr><td style="padding:0 24px 22px"><a href="${esc(options.button.url)}" style="display:inline-block;background:#0f5c4c;color:#ffffff;text-decoration:none;font-weight:bold;padding:11px 20px;border-radius:6px;font-size:15px">${esc(options.button.label)}</a></td></tr>` : ""}
${cardFoot(options.foot)}`;
}
const plain = (heading: string, rows: Row[], extra: string[]) =>
  [heading, "", ...rows.map(([label, value]) => `${label}: ${value.replace(/<br>/g, ", ").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')}`), "", ...extra].join("\n");

const whenRow = (meeting: { start: number; end: number }): Row => [
  "When",
  `<b>${esc(day(meeting.start))}</b><br>${time(meeting.start)} - ${time(meeting.end)} (Malaysia time)`,
];
const mapsUrl = (address: string) => `https://www.google.com/maps/search/?api=1&amp;query=${encodeURIComponent(address)}`;
const mapLink = (address: string) => `<br>${esc(address)}<br><a href="${mapsUrl(address)}" style="color:#0f5c4c">Open in Google Maps</a>`;
function whereText(meeting: MailMeeting): string {
  const videoAppName = meeting.videoType === "meet" ? "Google Meet" : meeting.videoType === "zoom" ? "Zoom" : meeting.videoUrl ? "Video link" : "No room";
  return meeting.videoUrl ? `Online, ${videoAppName}` : videoAppName;
}
function whereRow(meeting: MailMeeting): Row {
  if (meeting.room) return ["Where", esc([meeting.room.name, meeting.room.floor, meeting.room.location].filter(Boolean).join(", ")) + (meeting.room.address ? mapLink(meeting.room.address) : "")];
  return ["Where", esc(whereText(meeting))];
}
const joinButton = (meeting: MailMeeting, erp: string | null) =>
  !meeting.room && meeting.videoUrl
    ? { label: meeting.videoType === "meet" ? "Join Google Meet" : meeting.videoType === "zoom" ? "Join Zoom" : "Join the meeting", url: meeting.videoUrl }
    : erp
      ? { label: "Open in the ERP", url: erp }
      : undefined;

type MailRoom = { name: string; floor: string; location: string; address?: string };
type FactsCard = { brand: Brand; kicker?: string; heading: string; when: { start: number; end: number }; before?: { start: number; end: number }; room: MailRoom | null; placeText: string; rows: Row[]; button?: { label: string; url: string }; under?: string; foot: string };

const factLabel = (label: string) => `<div style="font-size:13px;color:#0f5c4c;font-weight:bold;padding-bottom:4px">${label}</div>`;
const mapIconButton = (address: string, assetBase: string) =>
  `<a href="${mapsUrl(address)}" target="_blank" title="Open in Google Maps" style="display:inline-block;background:#ffffff;border:1px solid #c9dccf;border-radius:8px;padding:9px;line-height:0"><img src="${esc(assetBase)}/map-pin.png" width="20" height="20" alt="Open in Google Maps" style="display:block;border:0;width:20px;height:20px"></a>`;
const newWindowButton = (button: { label: string; url: string }, assetBase: string) =>
  `<a href="${esc(button.url)}" target="_blank" style="display:inline-block;background:#0f5c4c;color:#ffffff;text-decoration:none;font-weight:bold;padding:11px 18px 11px 20px;border-radius:6px;font-size:15px;line-height:20px">${esc(button.label)}&nbsp;&nbsp;<img src="${esc(assetBase)}/external.png" width="16" height="16" alt="" style="display:inline-block;border:0;width:16px;height:16px;vertical-align:-2px"></a>`;

function factsBox(card: FactsCard): string {
  const { when, before, room } = card;
  const wasLine = before ? `<div style="font-size:14px;color:#7a837d;padding-top:6px">Was <span style="text-decoration:line-through">${esc(day(before.start))}, ${time(before.start)} - ${time(before.end)}</span></div>` : "";
  const place = room
    ? `<b>${esc(room.name)}</b>${[room.floor, room.location].filter(Boolean).map((part) => `, ${esc(part)}`).join("")}${room.address ? `<div style="font-size:14px;line-height:1.5;color:#4a544e;padding-top:2px">${esc(room.address)}</div>` : ""}`
    : `<b>${esc(card.placeText)}</b>`;
  const mapCell = room?.address ? `<td width="40" style="width:40px;vertical-align:top;padding-left:12px">${mapIconButton(room.address, card.brand.assetBase)}</td>` : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef5f1;border-radius:8px">
<tr><td style="padding:16px 18px 14px;font-size:17px;line-height:1.45">${factLabel(before ? "New time" : "When")}<b>${esc(day(when.start))}</b><br>${time(when.start)} - ${time(when.end)} <span style="font-size:14px;color:#4a544e">(Malaysia time)</span>${wasLine}</td></tr>
<tr><td style="padding:0 18px"><div style="border-top:1px solid #d3e3da;font-size:0;line-height:0">&nbsp;</div></td></tr>
<tr><td style="padding:14px 18px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="vertical-align:top;font-size:17px;line-height:1.45">${factLabel("Where")}${place}</td>${mapCell}</tr></table></td></tr>
</table>`;
}

function factsCard(card: FactsCard): string {
  return `${cardTop(card.brand)}
${card.kicker ? `<tr><td style="padding:24px 24px 0;font-size:14px;color:#0f5c4c;font-weight:bold">${esc(card.kicker)}</td></tr>` : ""}
<tr><td style="padding:${card.kicker ? "4px" : "24px"} 24px 16px;font-size:22px;font-weight:bold;line-height:1.3">${esc(card.heading)}</td></tr>
<tr><td style="padding:0 24px 18px">${factsBox(card)}</td></tr>
${card.rows.length ? `<tr><td style="padding:0 24px 20px">${rowsTable(card.rows)}</td></tr>` : ""}
${card.button ? `<tr><td style="padding:0 24px ${card.under ? "8px" : "24px"}">${newWindowButton(card.button, card.brand.assetBase)}</td></tr>` : ""}
${card.under ? `<tr><td style="padding:0 24px 22px;font-size:13px;color:#5b655f">${esc(card.under)}</td></tr>` : ""}
${cardFoot(card.foot)}`;
}

const videoLinkRow = (meeting: MailMeeting): Row[] =>
  !meeting.room && meeting.videoUrl ? [["Link", `<a href="${esc(meeting.videoUrl)}" style="color:#0f5c4c">${esc(meeting.videoUrl)}</a>`]] : [];

export function renderInvite(meeting: MailMeeting, by: string, organizer: Person, people: Person[], erp: string | null, brand: Brand): Rendered {
  const organizerText = esc([organizer.name, organizer.company, organizer.department].filter(Boolean).join(", "));
  const detailRows: Row[] = [["Organiser", organizerText]];
  if (people.length) detailRows.push(["People", esc(people.map((person) => person.name).join(", "))]);
  detailRows.push(...videoLinkRow(meeting));
  if (meeting.notes) detailRows.push(["Agenda", esc(meeting.notes).replace(/\n/g, "<br>")]);
  const heading = `${by} invited you to ${meeting.title}`;
  const foot = `You are in this meeting, so you will get a reminder before it starts. Questions? Contact ${organizer.name}, the organiser.`;
  const button = erp ? { label: "Open in the ERP", url: erp } : joinButton(meeting, null);
  return {
    subject: `Invitation: ${meeting.title}, ${shortDay(meeting.start)}, ${time(meeting.start)}`,
    html: factsCard({ brand, heading, when: meeting, room: meeting.room, placeText: whereText(meeting), rows: detailRows, button, foot }),
    text: plain(heading, [whenRow(meeting), whereRow(meeting), ...detailRows], [button ? `${button.label}: ${button.url}` : "", foot]),
  };
}

export function renderReminder(meeting: MailMeeting, minutes: number, organizer: Person, erp: string | null, brand: Brand): Rendered {
  const lead = minutes < 60 ? `${minutes} minutes` : minutes % 1440 === 0 ? `${minutes / 1440} day${minutes === 1440 ? "" : "s"}` : minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} minutes`;
  const rows: Row[] = [["Organiser", esc(organizer.name)]];
  const button = joinButton(meeting, erp);
  const foot = `Sent because you are in this meeting. Cannot make it? Tell ${organizer.name}, the organiser.`;
  return {
    subject: `Starts in ${lead}: ${meeting.title}, ${time(meeting.start)}`,
    html: factsCard({ brand, kicker: `Starts in ${lead}`, heading: meeting.title, when: meeting, room: meeting.room, placeText: whereText(meeting), rows, button, under: !meeting.room && meeting.videoUrl ? meeting.videoUrl.replace(/^https:\/\//, "") : undefined, foot }),
    text: plain(`Starts in ${lead}: ${meeting.title}`, [whenRow(meeting), whereRow(meeting), ...rows], [button ? `${button.label}: ${button.url}` : "", foot]),
  };
}

export function renderChanged(meeting: MailMeeting, by: string, before: { start: number; end: number }, organizer: Person, erp: string | null, brand: Brand): Rendered {
  const moved = before.start !== meeting.start || before.end !== meeting.end;
  const textRows: Row[] = moved
    ? [
        ["Now", `${esc(day(meeting.start))}, ${time(meeting.start)} - ${time(meeting.end)}`],
        ["Was", `${esc(day(before.start))}, ${time(before.start)} - ${time(before.end)}`],
        whereRow(meeting),
      ]
    : [whenRow(meeting), whereRow(meeting)];
  const rows = videoLinkRow(meeting);
  const heading = moved ? `${by} moved ${meeting.title}` : `${by} changed ${meeting.title}`;
  const foot = `Your reminder moves with it. If this does not work for you, tell ${organizer.name}, the organiser.`;
  const button = erp ? { label: "Open in the ERP", url: erp } : undefined;
  return {
    subject: moved ? `Moved: ${meeting.title} is now ${shortDay(meeting.start)}, ${time(meeting.start)}` : `Changed: ${meeting.title}, ${shortDay(meeting.start)}, ${time(meeting.start)}`,
    html: factsCard({ brand, heading, when: meeting, before: moved ? before : undefined, room: meeting.room, placeText: whereText(meeting), rows, button, foot }),
    text: plain(heading, [...textRows, ...rows], [button ? `${button.label}: ${button.url}` : "", foot]),
  };
}

export function renderCancelled(meeting: MailMeeting, by: string, brand: Brand): Rendered {
  const rows: Row[] = [
    ["Was", `<span style="text-decoration:line-through">${esc(day(meeting.start))}, ${time(meeting.start)} - ${time(meeting.end)}</span>`],
    ...(meeting.room ? ([["Where", `${esc(meeting.room.name)} is free again`]] as Row[]) : []),
  ];
  const heading = `${by} cancelled ${meeting.title}`;
  const foot = `Nothing to do. The reminder is cancelled too.`;
  return {
    subject: `Cancelled: ${meeting.title}, ${shortDay(meeting.start)}, ${time(meeting.start)}`,
    html: shell({ brand, bar: "#b42318", heading, rows, foot }),
    text: plain(heading, rows, [foot]),
  };
}

export function renderGuestConfirm(booking: { code: string; guestName: string; title: string; people: number; start: number; end: number; room: MailRoom }, viewUrl: string | null, brand: Brand): Rendered {
  const bookingRow: Row = ["Booking", `<b>${esc(booking.code)}</b>`];
  const meetingRow: Row = ["Meeting", esc(`${booking.title}, ${booking.people} ${booking.people === 1 ? "person" : "people"}`)];
  const roomRow: Row = ["Room", esc([booking.room.name, booking.room.floor, booking.room.location].filter(Boolean).join(", ")) + (booking.room.address ? mapLink(booking.room.address) : "")];
  const heading = `You are booked, ${booking.guestName}`;
  const foot = `Need to change the time? Cancel with the button above and book again with the same link.`;
  const button = viewUrl ? { label: "View or cancel your booking", url: viewUrl } : undefined;
  return {
    subject: `Booked: ${booking.room.name}, ${shortDay(booking.start)}, ${time(booking.start)} (${booking.code})`,
    html: factsCard({ brand, heading, when: booking, room: booking.room, placeText: booking.room.name, rows: [bookingRow, meetingRow], button, foot }),
    text: plain(heading, [bookingRow, whenRow(booking), roomRow, meetingRow], [button ? `${button.label}: ${button.url}` : "", foot]),
  };
}

export function renderGuestNotice(booking: { guestName: string; company: string; phone: string; email: string; title: string; people: number; start: number; end: number; roomName: string; linkName: string }, erp: string | null, brand: Brand): Rendered {
  const rows: Row[] = [
    ["When", `<b>${esc(day(booking.start))}, ${time(booking.start)} - ${time(booking.end)}</b>`],
    ["Room", esc(booking.roomName)],
    ["Meeting", esc(`${booking.title}, ${booking.people} ${booking.people === 1 ? "person" : "people"}`)],
    ["Guest", `${esc([booking.guestName, booking.company].filter(Boolean).join(", "))}<br>${esc([booking.phone, booking.email].filter(Boolean).join(" · "))}`],
    ["Link", esc(booking.linkName)],
  ];
  const heading = `${booking.guestName}${booking.company ? ` from ${booking.company}` : ""} booked a room`;
  const foot = "You can cancel it from the meeting in the ERP; the guest is told.";
  return {
    subject: `Guest booking: ${booking.company || booking.guestName}, ${booking.roomName}, ${shortDay(booking.start)}, ${time(booking.start)}`,
    html: shell({ brand, heading, rows, button: erp ? { label: "Open in the ERP", url: erp } : undefined, foot }),
    text: plain(heading, rows, [erp ? `Open in the ERP: ${erp}` : "", foot]),
  };
}

export async function enqueue(db: Exec, meetingId: number | null, kind: string, to: string[], mail: Mail): Promise<void> {
  const emails = [...new Set(to.map((email) => email.trim().toLowerCase()).filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))];
  for (const email of emails) {
    await db.execute(sql`INSERT INTO meeting_mail (meeting_id, kind, via, from_addr, to_emails, subject, html, text_body) VALUES (${meetingId}, ${kind}, ${mail.via}, ${mail.from}, ARRAY[${email}]::text[], ${mail.subject}, ${mail.html}, ${mail.text})`);
  }
}

const CLAIM_BATCH = 20;
const MAX_TRIES = 5;

export type ClaimedMail = { id: number; from: string; to: string[]; subject: string; html: string; text: string };

// The ERP that sends a system's emails: its own, except IT Support and HRIS, which have no mail of their own and use Houzs.
export const viaFor = (system: string) => (system === "IT" || system === "HR" || !system ? "HC" : system);

export async function claimMail(db: Exec, system: string): Promise<ClaimedMail[]> {
  const claimedRows = await rows<{ id: number; from_addr: string; to_emails: string[]; subject: string; html: string; text_body: string }>(
    db,
    sql`UPDATE meeting_mail SET claimed_at = now(), attempts = attempts + 1
        WHERE id IN (SELECT id FROM meeting_mail
                     WHERE via = ${system} AND sent_at IS NULL AND attempts < ${MAX_TRIES}
                       AND (claimed_at IS NULL OR claimed_at < now() - interval '10 minutes')
                     ORDER BY id LIMIT ${CLAIM_BATCH} FOR UPDATE SKIP LOCKED)
        RETURNING id, from_addr, to_emails, subject, html, text_body`,
  );
  return claimedRows.sort((first, second) => first.id - second.id).map((claimed) => ({ id: Number(claimed.id), from: claimed.from_addr, to: claimed.to_emails, subject: claimed.subject, html: claimed.html, text: claimed.text_body }));
}

export async function reportMail(db: Exec, system: string, results: { id: number; error: string | null }[]): Promise<number> {
  let updatedCount = 0;
  for (const result of results) {
    const done = result.error
      ? await rows<{ id: number }>(db, sql`UPDATE meeting_mail SET claimed_at = NULL, last_error = ${result.error.slice(0, 300)} WHERE id = ${result.id} AND via = ${system} AND sent_at IS NULL RETURNING id`)
      : await rows<{ id: number }>(db, sql`UPDATE meeting_mail SET sent_at = now(), claimed_at = NULL, last_error = NULL WHERE id = ${result.id} AND via = ${system} AND sent_at IS NULL RETURNING id`);
    updatedCount += done.length;
  }
  return updatedCount;
}

type DueRow = { id: number; created_in: string; guest_emails: string[] | null; address: string | null; title: string; starts_at: Date; ends_at: Date; organizer: string; notes: string; video_type: string; video_url: string; reminders: unknown; room_id: number | null; room_name: string | null; floor: string | null; location: string | null; seats: number | null };

export async function loadMailMeeting(db: Exec, id: number): Promise<MailMeeting | null> {
  const [dueRow] = await rows<DueRow>(
    db,
    sql`SELECT m.id, m.created_in, m.guest_emails, m.title, m.starts_at, m.ends_at, m.organizer, m.notes, m.video_type, m.video_url, m.reminders, m.room_id, r.name AS room_name, r.floor, r.location, r.address, r.seats
        FROM meetings m LEFT JOIN meeting_rooms r ON r.id = m.room_id WHERE m.id = ${id}`,
  );
  if (!dueRow) return null;
  return toMail(dueRow, (await rows<{ person_key: string }>(db, sql`SELECT person_key FROM meeting_attendees WHERE meeting_id = ${id}`)).map((attendee) => attendee.person_key));
}

function toMail(dueRow: DueRow, attendees: string[]): MailMeeting {
  return {
    id: dueRow.id,
    system: dueRow.created_in,
    title: dueRow.title,
    start: new Date(dueRow.starts_at).getTime(),
    end: new Date(dueRow.ends_at).getTime(),
    organizer: dueRow.organizer,
    people: [dueRow.organizer, ...attendees.filter((attendee) => attendee !== dueRow.organizer)],
    notes: dueRow.notes ?? "",
    videoType: dueRow.video_type,
    videoUrl: dueRow.video_url ?? "",
    room: dueRow.room_id && dueRow.room_name ? { name: dueRow.room_name, floor: dueRow.floor ?? "", location: dueRow.location ?? "", address: dueRow.address ?? "", seats: dueRow.seats ?? 0 } : null,
    guestEmails: Array.isArray(dueRow.guest_emails) ? dueRow.guest_emails : [],
  };
}

// A reminder is due once start minus its minutes has passed and the meeting has not started; recorded per start time, so it goes out once.
export async function sendDueReminders(env: Env, db: Exec, now = Date.now()): Promise<number> {
  const dueRows = await rows<DueRow>(
    db,
    sql`SELECT m.id, m.created_in, m.guest_emails, m.title, m.starts_at, m.ends_at, m.organizer, m.notes, m.video_type, m.video_url, m.reminders, m.room_id, r.name AS room_name, r.floor, r.location, r.address, r.seats
        FROM meetings m LEFT JOIN meeting_rooms r ON r.id = m.room_id
        WHERE m.status = 'scheduled' AND m.starts_at > ${new Date(now).toISOString()}::timestamptz AND m.starts_at <= ${new Date(now + 7 * 86400_000).toISOString()}::timestamptz`,
  );
  let sentCount = 0;
  for (const row of dueRows) {
    const reminderSettings = (Array.isArray(row.reminders) ? row.reminders : []) as { min?: number; ch?: string[] }[];
    const start = new Date(row.starts_at).getTime();
    for (const reminderSetting of reminderSettings) {
      const minutesBefore = Number(reminderSetting.min);
      if (!Number.isFinite(minutesBefore) || now < start - minutesBefore * 60_000) continue;
      const claimed = await rows<{ meeting_id: number }>(
        db,
        sql`INSERT INTO meeting_reminders_sent (meeting_id, minutes, starts_at) VALUES (${row.id}, ${minutesBefore}, ${new Date(row.starts_at).toISOString()}::timestamptz) ON CONFLICT DO NOTHING RETURNING meeting_id`,
      );
      if (!claimed.length) continue;
      const attendees = (await rows<{ person_key: string }>(db, sql`SELECT person_key FROM meeting_attendees WHERE meeting_id = ${row.id}`)).map((attendee) => attendee.person_key);
      const mailMeeting = toMail(row, attendees);
      const channels = reminderSetting.ch ?? ["erp"];
      if (channels.includes("erp")) await notify(db, mailMeeting.people, `Starts at ${time(mailMeeting.start)}: ${mailMeeting.title}${mailMeeting.room ? ` in ${mailMeeting.room.name}` : mailMeeting.videoUrl ? `, ${mailMeeting.videoUrl}` : ""}.`, mailMeeting.id);
      if (channels.includes("email")) {
        const personByKey = await peopleByKey(db, mailMeeting.people);
        const organizerPerson = personByKey.get(mailMeeting.organizer)!;
        for (const person of personByKey.values()) if (person.email) await enqueue(db, mailMeeting.id, "reminder", [person.email], withFrom(env, mailMeeting.system, (brand) => renderReminder(mailMeeting, minutesBefore, organizerPerson, erpUrl(env, person.system), brand)));
        if (mailMeeting.guestEmails.length) await enqueue(db, mailMeeting.id, "reminder", mailMeeting.guestEmails, withFrom(env, mailMeeting.system, (brand) => renderReminder(mailMeeting, minutesBefore, organizerPerson, null, brand)));
      }
      sentCount++;
    }
  }
  return sentCount;
}

export async function mailInvites(env: Env, db: Exec, meetingId: number, to: string[], byKey: string, guests: string[]): Promise<void> {
  const mailMeeting = await loadMailMeeting(db, meetingId);
  if (!mailMeeting || (!to.length && !guests.length)) return;
  const personByKey = await peopleByKey(db, [...mailMeeting.people, byKey, ...to]);
  const others = (recipientKey: string) => mailMeeting.people.filter((x) => x !== recipientKey && x !== mailMeeting.organizer).map((x) => personByKey.get(x)!).filter(Boolean);
  for (const recipientKey of to) {
    const person = personByKey.get(recipientKey);
    if (person?.email) await enqueue(db, mailMeeting.id, "invite", [person.email], withFrom(env, mailMeeting.system, (brand) => renderInvite(mailMeeting, personByKey.get(byKey)?.name ?? byKey, personByKey.get(mailMeeting.organizer)!, others(recipientKey), erpUrl(env, person.system), brand)));
  }
  if (guests.length) await enqueue(db, mailMeeting.id, "invite", guests, withFrom(env, mailMeeting.system, (brand) => renderInvite(mailMeeting, personByKey.get(byKey)?.name ?? byKey, personByKey.get(mailMeeting.organizer)!, others(""), null, brand)));
}

export async function mailChanged(env: Env, db: Exec, meetingId: number, to: string[], byKey: string, before: { start: number; end: number }, guests: string[]): Promise<void> {
  const mailMeeting = await loadMailMeeting(db, meetingId);
  if (!mailMeeting || (!to.length && !guests.length)) return;
  const personByKey = await peopleByKey(db, [...mailMeeting.people, byKey, ...to]);
  for (const recipientKey of to) {
    const person = personByKey.get(recipientKey);
    if (person?.email) await enqueue(db, mailMeeting.id, "changed", [person.email], withFrom(env, mailMeeting.system, (brand) => renderChanged(mailMeeting, personByKey.get(byKey)?.name ?? byKey, before, personByKey.get(mailMeeting.organizer)!, erpUrl(env, person.system), brand)));
  }
  if (guests.length) await enqueue(db, mailMeeting.id, "changed", guests, withFrom(env, mailMeeting.system, (brand) => renderChanged(mailMeeting, personByKey.get(byKey)?.name ?? byKey, before, personByKey.get(mailMeeting.organizer)!, null, brand)));
}

export async function mailCancelled(env: Env, db: Exec, meetingId: number, to: string[], byName: string, guestEmail: string | null, guests: string[]): Promise<void> {
  const mailMeeting = await loadMailMeeting(db, meetingId);
  if (!mailMeeting) return;
  const personByKey = await peopleByKey(db, to);
  const emails = [...[...personByKey.values()].map((person) => person.email).filter((email): email is string => Boolean(email)), ...(guestEmail ? [guestEmail] : []), ...guests];
  await enqueue(db, mailMeeting.id, "cancelled", emails, withFrom(env, mailMeeting.system, (brand) => renderCancelled(mailMeeting, byName, brand)));
}

export function withFrom(env: Env, system: string, render: (brand: Brand) => Rendered): Mail {
  return { ...render(brandFor(env, system)), from: senderFor(env, system), via: viaFor(system) };
}

export { erpUrl };
