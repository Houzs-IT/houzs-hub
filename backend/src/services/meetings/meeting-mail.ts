// The hub writes meeting emails into meeting_mail; the ERP the meeting was made in claims and sends them via its Mail Center.
// A claim with no report is offered again after 10 minutes, at most 5 tries.
import { sql } from "drizzle-orm";
import type { Env } from "../../types";
import { MEETING_LIMITS, MIN, notify, rows, type Exec } from "./";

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
const HC_LOGO = { file: "hc.png", width: 137, height: 40 };
const LOGOS: Record<string, { file: string; width: number; height: number }> = {
  HC: HC_LOGO,
  IT: HC_LOGO,
  HR: HC_LOGO,
  HK: { file: "hk.png", width: 115, height: 48 },
  CARRES: { file: "carres.png", width: 181, height: 32 },
  CONTS: { file: "conts.png", width: 68, height: 56 },
};
export function brandFor(env: Env, system: string): Brand {
  const logo = LOGOS[system] ?? HC_LOGO;
  const base = (env.MEETING_LOGO_BASE ?? "https://support.houzscentury.com/mail").replace(/\/+$/, "");
  return { name: brandOf(senderFor(env, system)), logo: { url: `${base}/${logo.file}`, width: logo.width, height: logo.height }, assetBase: base };
}

const fallbackPerson = (key: string): Person => ({ key, name: key, email: key.includes("@") ? key : null, system: "", company: "", department: "" });

export async function peopleByKey(db: Exec, keys: string[]): Promise<Map<string, Person>> {
  const people = new Map<string, Person>();
  const uniqueKeys = [...new Set(keys.filter(Boolean))];
  if (!uniqueKeys.length) return people;
  const personRows = await rows<{ person_key: string; name: string; email: string | null; system_code: string; company: string; department: string }>(
    db,
    sql`SELECT DISTINCT ON (person_key) person_key, name, email, system_code, company, department FROM meeting_people WHERE person_key IN ${uniqueKeys} ORDER BY person_key, synced_at DESC`,
  );
  for (const person of personRows) people.set(person.person_key, { key: person.person_key, name: person.name, email: person.email || (person.person_key.includes("@") ? person.person_key : null), system: person.system_code, company: person.company, department: person.department });
  for (const personKey of uniqueKeys) if (!people.has(personKey)) people.set(personKey, fallbackPerson(personKey));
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

type Row = [label: string, html: string, text?: string];
type MailRoom = { name: string; floor: string; location: string; address?: string };
type Tone = "green" | "blue" | "amber" | "red";
const TONES: Record<Tone, { background: string; text: string }> = {
  green: { background: "#e3f1ea", text: "#0f5c4c" },
  blue: { background: "#e3eefa", text: "#1d5c99" },
  amber: { background: "#fdf1c7", text: "#8a5a00" },
  red: { background: "#fde4e1", text: "#b42318" },
};
type Card = { brand: Brand; bar?: string; pill: { text: string; tone: Tone }; heading: string; facts: Row[]; factsBackground?: string; button?: { label: string; url: string }; under?: { text: string; url: string }; foot: string };

const cardTop = (brand: Brand, bar: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:20px 12px;background:#f2f3f1">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #dfe3dc;border-radius:10px;font-family:Arial,Helvetica,sans-serif;color:#1d2420">
<tr><td style="padding:18px 24px;background:#f1f6f3;border-radius:10px 10px 0 0;border-bottom:3px solid ${bar};font-size:13px;color:#5b655f">${
  brand.logo
    ? `<img src="${esc(brand.logo.url)}" width="${brand.logo.width}" height="${brand.logo.height}" alt="${esc(brand.name)}" style="display:block;border:0;height:${brand.logo.height}px;width:${brand.logo.width}px">`
    : esc(brand.name)
}</td></tr>`;
const pillHtml = (pill: Card["pill"]) =>
  `<span style="display:inline-block;background:${TONES[pill.tone].background};color:${TONES[pill.tone].text};font-size:12px;font-weight:bold;line-height:16px;padding:4px 8px;border-radius:4px">${esc(pill.text)}</span>`;
const factsBox = (facts: Row[], background: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${background};border-radius:8px"><tr><td style="padding:16px 18px 2px">${facts
    .map(([label, value]) => `<div style="font-size:12px;color:#6b746e;text-transform:uppercase;letter-spacing:.04em;padding-bottom:3px">${esc(label)}</div><div style="font-size:15px;line-height:1.5;padding-bottom:14px">${value}</div>`)
    .join("")}</td></tr></table>`;
const primaryButton = (button: { label: string; url: string }, assetBase: string) =>
  `<a href="${esc(button.url)}" target="_blank" style="display:block;background:#0f5c4c;color:#ffffff;text-align:center;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:6px;font-size:15px;line-height:20px">${esc(button.label)}&nbsp;&nbsp;<img src="${esc(assetBase)}/external.png" width="14" height="14" alt="" style="display:inline-block;border:0;width:14px;height:14px;vertical-align:-1px"></a>`;

function card(options: Card): string {
  return `${cardTop(options.brand, options.bar ?? "#0f5c4c")}
<tr><td style="padding:22px 24px 0">${pillHtml(options.pill)}</td></tr>
<tr><td style="padding:12px 24px 16px;font-size:22px;font-weight:bold;line-height:1.3">${esc(options.heading)}</td></tr>
<tr><td style="padding:0 24px 20px">${factsBox(options.facts, options.factsBackground ?? "#f3f5f3")}</td></tr>
${options.button ? `<tr><td style="padding:0 24px ${options.under ? "8px" : "22px"}">${primaryButton(options.button, options.brand.assetBase)}</td></tr>` : ""}
${options.under ? `<tr><td style="padding:0 24px 22px;text-align:center;font-size:13px"><a href="${esc(options.under.url)}" style="color:#0f5c4c">${esc(options.under.text)}</a></td></tr>` : ""}
<tr><td style="padding:14px 24px 18px;border-top:1px solid #eceee9;font-size:13px;line-height:1.5;color:#5b655f">${esc(options.foot)}</td></tr>
</table></body></html>`;
}

const decodeEntities = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const stripTags = (html: string) => html.replace(/<br>/g, ", ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
const linkToText = (_match: string, href: string, label: string) => (stripTags(label) === href ? href : `${stripTags(label)}: ${href}`);
const plain = (heading: string, rows: Row[], extra: string[]) =>
  [heading, "", ...rows.map(([label, value, text]) => `${label}: ${text ?? decodeEntities(stripTags(value.replace(/<a href="([^"]+)"[^>]*>(.*?)<\/a>/g, linkToText)))}`), "", ...extra].join("\n");

const timeRange = (span: { start: number; end: number }) => `${esc(day(span.start))}<br>${time(span.start)} - ${time(span.end)}`;
const whenField = (span: { start: number; end: number }): Row => ["When", `${timeRange(span)} (Malaysia time)`];
const mapsUrl = (address: string) => `https://www.google.com/maps/search/?api=1&amp;query=${encodeURIComponent(address)}`;
const mapLink = (address: string, assetBase: string) =>
  `<a href="${mapsUrl(address)}" target="_blank" style="display:inline-block;padding:6px 0 2px;color:#0f5c4c;font-size:13px;text-decoration:none"><img src="${esc(assetBase)}/map-pin.png" width="12" height="12" alt="" style="display:inline-block;border:0;width:12px;height:12px;vertical-align:-1px">&nbsp;View on Google Maps</a>`;
function whereField(room: MailRoom | null, placeText: string, assetBase: string): Row {
  if (!room) return ["Where", esc(placeText)];
  const place = esc([room.name, room.floor, room.location].filter(Boolean).join(", "));
  return ["Where", room.address ? `${place}<br><span style="font-size:13px;color:#5b655f">${esc(room.address)}</span><br>${mapLink(room.address, assetBase)}` : place];
}
function whereText(meeting: MailMeeting): string {
  const videoAppName = meeting.videoType === "meet" ? "Google Meet" : meeting.videoType === "zoom" ? "Zoom" : meeting.videoUrl ? "Video link" : "No room";
  return meeting.videoUrl ? `Online, ${videoAppName}` : videoAppName;
}
const organiserField = (organizer: Person): Row => ["Organiser", esc(organizer.department ? `${organizer.name} (${organizer.department})` : organizer.name)];
const videoLinkFields = (meeting: MailMeeting): Row[] =>
  !meeting.room && meeting.videoUrl ? [["Link", `<a href="${esc(meeting.videoUrl)}" style="color:#0f5c4c">${esc(meeting.videoUrl)}</a>`]] : [];
const erpButton = (erp: string | null) => (erp ? { label: "Open in ERP", url: erp } : undefined);
const joinButton = (meeting: MailMeeting, erp: string | null) =>
  !meeting.room && meeting.videoUrl
    ? { label: meeting.videoType === "meet" ? "Join Google Meet" : meeting.videoType === "zoom" ? "Join Zoom" : "Join the meeting", url: meeting.videoUrl }
    : erpButton(erp);
const initialsOf = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? (words.at(-1)?.[0] ?? "") : "")).toUpperCase();
};
const contactLink = (href: string, icon: string, label: string, assetBase: string) =>
  `<div><a href="${esc(href)}" style="display:inline-block;padding:11px 0;line-height:22px;color:#0f5c4c;font-size:14px;text-decoration:none"><img src="${esc(assetBase)}/${icon}" width="14" height="14" alt="" style="display:inline-block;border:0;width:14px;height:14px;vertical-align:-2px">&nbsp;&nbsp;${esc(label)}</a></div>`;
function guestField(guest: { guestName: string; company: string; phone: string; email: string }, assetBase: string): Row {
  const dialNumber = guest.phone.replace(/[^\d+]/g, "");
  const details = [
    `<div style="font-weight:bold">${esc(guest.guestName)}</div>`,
    guest.company ? `<div style="font-size:14px;color:#5b655f">${esc(guest.company)}</div>` : "",
    dialNumber ? contactLink(`tel:${dialNumber}`, "phone.png", guest.phone, assetBase) : "",
    guest.email ? contactLink(`mailto:${encodeURIComponent(guest.email).replace("%40", "@")}`,"mail.png", guest.email, assetBase) : "",
  ].join("");
  const html = `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="36" style="width:36px;vertical-align:top;padding-right:12px"><div style="width:36px;height:36px;line-height:36px;border-radius:18px;background:#e3f1ea;color:#0f5c4c;font-size:13px;font-weight:bold;text-align:center">${esc(initialsOf(guest.guestName))}</div></td><td style="vertical-align:top">${details}</td></tr></table>`;
  return ["Guest", html, [guest.guestName, guest.company, guest.phone, guest.email].filter(Boolean).join(", ")];
}
const buttonLine = (button: { label: string; url: string } | undefined) => (button ? `${button.label}: ${button.url}` : "");

export function renderInvite(meeting: MailMeeting, by: string, organizer: Person, people: Person[], erp: string | null, brand: Brand): Rendered {
  const facts: Row[] = [whenField(meeting), whereField(meeting.room, whereText(meeting), brand.assetBase), organiserField(organizer)];
  if (people.length) facts.push(["People", esc(people.map((person) => person.name).join(", "))]);
  facts.push(...videoLinkFields(meeting));
  if (meeting.notes) facts.push(["Agenda", esc(meeting.notes).replace(/\n/g, "<br>")]);
  const heading = `${by} invited you to ${meeting.title}`;
  const foot = `You'll get a reminder before it starts. Ask ${organizer.name} if you have questions.`;
  const button = erpButton(erp) ?? joinButton(meeting, null);
  return {
    subject: `Invitation: ${meeting.title}, ${shortDay(meeting.start)}, ${time(meeting.start)}`,
    html: card({ brand, pill: { text: "Meeting invitation", tone: "green" }, heading, facts, button, foot }),
    text: plain(heading, facts, [buttonLine(button), foot]),
  };
}

export function renderReminder(meeting: MailMeeting, minutes: number, organizer: Person, erp: string | null, brand: Brand): Rendered {
  const lead = minutes < 60 ? `${minutes} minutes` : minutes % 1440 === 0 ? `${minutes / 1440} day${minutes === 1440 ? "" : "s"}` : minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} minutes`;
  const isOnline = !meeting.room && Boolean(meeting.videoUrl);
  const facts: Row[] = [whenField(meeting), whereField(meeting.room, whereText(meeting), brand.assetBase), organiserField(organizer)];
  const button = joinButton(meeting, erp);
  const foot = `You're getting this because you're in the meeting. If you can't make it, let ${organizer.name} know.`;
  return {
    subject: `Starts in ${lead}: ${meeting.title}, ${time(meeting.start)}`,
    html: card({ brand, pill: { text: `Starts in ${lead}`, tone: isOnline ? "blue" : "green" }, heading: meeting.title, facts, button, under: isOnline ? { text: meeting.videoUrl.replace(/^https:\/\//, ""), url: meeting.videoUrl } : undefined, foot }),
    text: plain(`Starts in ${lead}: ${meeting.title}`, facts, [buttonLine(button), foot]),
  };
}

export function renderChanged(meeting: MailMeeting, by: string, before: { start: number; end: number }, organizer: Person, erp: string | null, brand: Brand): Rendered {
  const moved = before.start !== meeting.start || before.end !== meeting.end;
  const timeField: Row = moved
    ? ["New time", `${timeRange(meeting)} (Malaysia time)<br><span style="font-size:13px;color:#7a837d">Was: <span style="text-decoration:line-through">${timeRange(before)}</span></span>`]
    : whenField(meeting);
  const facts: Row[] = [timeField, whereField(meeting.room, whereText(meeting), brand.assetBase), ...videoLinkFields(meeting)];
  const heading = moved ? `${by} moved ${meeting.title}` : `${by} changed ${meeting.title}`;
  const foot = `Your reminder is now set for the new time. If you can't make it, let ${organizer.name} know.`;
  const button = erpButton(erp);
  return {
    subject: moved ? `Moved: ${meeting.title} is now ${shortDay(meeting.start)}, ${time(meeting.start)}` : `Changed: ${meeting.title}, ${shortDay(meeting.start)}, ${time(meeting.start)}`,
    html: card({ brand, pill: { text: moved ? "⚠︎ RESCHEDULED" : "⚠︎ UPDATED", tone: "amber" }, heading, facts, button, foot }),
    text: plain(heading, facts, [buttonLine(button), foot]),
  };
}

export function renderCancelled(meeting: MailMeeting, by: string, brand: Brand): Rendered {
  const facts: Row[] = [whenField(meeting)];
  if (meeting.room) facts.push(["Room", `${esc(meeting.room.name)} is free again`]);
  const heading = `${by} cancelled ${meeting.title}`;
  const foot = `You don't need to do anything. Your reminder is cancelled too.`;
  return {
    subject: `Cancelled: ${meeting.title}, ${shortDay(meeting.start)}, ${time(meeting.start)}`,
    html: card({ brand, bar: "#b42318", pill: { text: "✕ CANCELLED", tone: "red" }, heading, facts, factsBackground: "#fdf1f0", foot }),
    text: plain(heading, facts, [foot]),
  };
}

export function renderGuestConfirm(booking: { code: string; guestName: string; title: string; people: number; start: number; end: number; room: MailRoom }, viewUrl: string | null, brand: Brand): Rendered {
  const facts: Row[] = [
    whenField(booking),
    whereField(booking.room, booking.room.name, brand.assetBase),
    ["Booking", esc(booking.code)],
    ["Meeting", esc(`${booking.title}, ${booking.people} ${booking.people === 1 ? "person" : "people"}`)],
  ];
  const heading = `You are booked, ${booking.guestName}`;
  const foot = `To change the time, cancel with the button above and book again with the same link.`;
  const button = viewUrl ? { label: "View or cancel your booking", url: viewUrl } : undefined;
  return {
    subject: `Booked: ${booking.room.name}, ${shortDay(booking.start)}, ${time(booking.start)} (${booking.code})`,
    html: card({ brand, pill: { text: "✓ BOOKING CONFIRMED", tone: "green" }, heading, facts, button, foot }),
    text: plain(heading, facts, [buttonLine(button), foot]),
  };
}

export function renderGuestNotice(booking: { guestName: string; company: string; phone: string; email: string; title: string; people: number; start: number; end: number; roomName: string; linkName: string }, erp: string | null, brand: Brand): Rendered {
  const facts: Row[] = [
    whenField(booking),
    ["Room", esc(booking.roomName)],
    ["Meeting", esc(`${booking.title}, ${booking.people} ${booking.people === 1 ? "person" : "people"}`)],
    guestField(booking, brand.assetBase),
    ["Link", esc(booking.linkName)],
  ];
  const heading = `${booking.guestName}${booking.company ? ` from ${booking.company}` : ""} booked a room`;
  const foot = "To cancel, open the meeting in the ERP. The guest gets an email when you do.";
  const button = erpButton(erp);
  return {
    subject: `Guest booking: ${booking.company || booking.guestName}, ${booking.roomName}, ${shortDay(booking.start)}, ${time(booking.start)}`,
    html: card({ brand, pill: { text: "Guest booking", tone: "green" }, heading, facts, button, foot }),
    text: plain(heading, facts, [buttonLine(button), foot]),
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
        WHERE m.status = 'scheduled' AND m.starts_at > ${new Date(now).toISOString()}::timestamptz AND m.starts_at <= ${new Date(now + MEETING_LIMITS.reminderLookaheadMs).toISOString()}::timestamptz`,
  );
  let sentCount = 0;
  for (const row of dueRows) {
    const reminderSettings = (Array.isArray(row.reminders) ? row.reminders : []) as { min?: number; ch?: string[] }[];
    const start = new Date(row.starts_at).getTime();
    for (const reminderSetting of reminderSettings) {
      const minutesBefore = Number(reminderSetting.min);
      if (!Number.isFinite(minutesBefore) || now < start - minutesBefore * MIN) continue;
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
        const organizerPerson = personByKey.get(mailMeeting.organizer) ?? fallbackPerson(mailMeeting.organizer);
        for (const person of personByKey.values()) if (person.email) await enqueue(db, mailMeeting.id, "reminder", [person.email], withFrom(env, mailMeeting.system, (brand) => renderReminder(mailMeeting, minutesBefore, organizerPerson, erpUrl(env, person.system), brand)));
        if (mailMeeting.guestEmails.length) await enqueue(db, mailMeeting.id, "reminder", mailMeeting.guestEmails, withFrom(env, mailMeeting.system, (brand) => renderReminder(mailMeeting, minutesBefore, organizerPerson, null, brand)));
      }
      sentCount++;
    }
  }
  return sentCount;
}

type FanOutContext = { mailMeeting: MailMeeting; personByKey: Map<string, Person>; byName: string; organizer: Person };

async function fanOutMail(
  env: Env,
  db: Exec,
  meetingId: number,
  to: string[],
  byKey: string,
  guests: string[],
  kind: string,
  render: (context: FanOutContext, recipient: Person | null, brand: Brand) => Rendered,
): Promise<void> {
  const mailMeeting = await loadMailMeeting(db, meetingId);
  if (!mailMeeting || (!to.length && !guests.length)) return;
  const personByKey = await peopleByKey(db, [...mailMeeting.people, byKey, ...to]);
  const context: FanOutContext = { mailMeeting, personByKey, byName: personByKey.get(byKey)?.name ?? byKey, organizer: personByKey.get(mailMeeting.organizer) ?? fallbackPerson(mailMeeting.organizer) };
  for (const recipientKey of to) {
    const person = personByKey.get(recipientKey);
    if (person?.email) await enqueue(db, mailMeeting.id, kind, [person.email], withFrom(env, mailMeeting.system, (brand) => render(context, person, brand)));
  }
  if (guests.length) await enqueue(db, mailMeeting.id, kind, guests, withFrom(env, mailMeeting.system, (brand) => render(context, null, brand)));
}

export async function mailInvites(env: Env, db: Exec, meetingId: number, to: string[], byKey: string, guests: string[]): Promise<void> {
  await fanOutMail(env, db, meetingId, to, byKey, guests, "invite", ({ mailMeeting, personByKey, byName, organizer }, recipient, brand) => {
    const others = mailMeeting.people.filter((key) => key !== (recipient?.key ?? "") && key !== mailMeeting.organizer).map((key) => personByKey.get(key)).filter((person): person is Person => Boolean(person));
    return renderInvite(mailMeeting, byName, organizer, others, recipient ? erpUrl(env, recipient.system) : null, brand);
  });
}

export async function mailChanged(env: Env, db: Exec, meetingId: number, to: string[], byKey: string, before: { start: number; end: number }, guests: string[]): Promise<void> {
  await fanOutMail(env, db, meetingId, to, byKey, guests, "changed", ({ mailMeeting, byName, organizer }, recipient, brand) =>
    renderChanged(mailMeeting, byName, before, organizer, recipient ? erpUrl(env, recipient.system) : null, brand),
  );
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
