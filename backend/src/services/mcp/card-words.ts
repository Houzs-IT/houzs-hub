// How a card prints a value a person cannot read as stored: staff and room numbers become names, and meeting times are
// shown in Malaysia time. The proposal itself keeps the stored values.
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time.ts";
import { showName, showValue } from "./card-text.ts";
import { asRecord, asRecordList, asText, type UnknownRecord } from "./coerce.ts";
import type { CatalogEntry } from "./write-catalog.ts";

type Read = (path: string) => Promise<{ status: number; body: unknown }>;
type ShowValue = (value: unknown) => string;
export type CardWords = { labelOf: (field: string) => string; show: (field: string, value: unknown) => string | null };

const LABELS: Record<string, string> = { assignee_id: "Assignee", assigneeId: "Assignee", start: "Start", end: "End", roomId: "Room", rooms: "Rooms", attendees: "People", hosts: "Hosts" };
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/;

export const readMoment = (value: unknown): number | null => {
  const time = typeof value === "string" && MOMENT.test(value) ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? null : time;
};

const SECOND_FORMAT = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: "UTC" });
const DAY_FORMAT = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const HOUR_FORMAT = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
function showMoment(value: unknown): string {
  const time = readMoment(value);
  if (time === null) return showValue(value);
  const local = new Date(time + MALAYSIA_UTC_OFFSET_MS);
  return `${DAY_FORMAT.format(local)}, ${(time % 60_000 ? SECOND_FORMAT : HOUR_FORMAT).format(local)} (Malaysia time)`;
}

const OWN_WORDS = ["nobody", "no room", "every room"];
// A name with a comma or brackets, or that is one of the card's own words, stands in quotes: it could pass for two names,
// for the note after a name, or for a blank.
function quoteName(typed: string): string {
  const name = showName(typed);
  return /[,()]/.test(name) || OWN_WORDS.includes(name.trim().toLowerCase()) ? `"${name}"` : name;
}

// Two rows with the same name are told apart by what is added in brackets, and by their key when that is the same too.
function nameFrom(rows: readonly UnknownRecord[], key: string, tellApart: (row: UnknownRecord) => string, missing: (id: string) => string): ShowValue {
  return (id) => {
    const row = rows.find((candidate) => asText(candidate[key]) === asText(id));
    if (!row) return missing(showName(asText(id)));
    const name = asText(row.name);
    const namesakes = rows.filter((candidate) => candidate !== row && asText(candidate.name) === name);
    if (!namesakes.length) return quoteName(name);
    const isTold = namesakes.every((namesake) => tellApart(namesake) !== tellApart(row));
    return `${quoteName(name)} (${(isTold ? [tellApart(row)] : [...new Set([tellApart(row), asText(row[key])])]).map(showName).join(", ")})`;
  };
}

const isEmpty = (value: unknown): boolean => value === null || value === undefined || value === "";

export async function loadCardWords(entry: CatalogEntry, body: UnknownRecord, record: UnknownRecord | null, read: Read): Promise<CardWords> {
  const shows: Record<string, ShowValue> = {};
  if (body.assignee_id !== undefined || (entry.id === "tickets_pickup" && !isEmpty(record?.assigneeId))) {
    const reply = await read("/api/v1/dev/users");
    if (reply.status === 200) {
      const showUser = nameFrom(asRecordList(asRecord(reply.body).users), "id", (user) => `id ${asText(user.id)}`, (id) => `hub user ${id}, no longer active`);
      shows.assignee_id = shows.assigneeId = (value) => (isEmpty(value) ? "nobody" : showUser(value));
    }
  }
  if (entry.module === "meetings" && ["meeting", "meeting_link"].includes(entry.entity)) {
    if (entry.entity === "meeting") shows.start = shows.end = showMoment;
    const isNamed = ["roomId", "rooms", "attendees", "hosts"].some((field) => body[field] !== undefined || (record !== null && !isEmpty(record[field])));
    const reply = isNamed ? await read("/api/v1/meetings/bootstrap") : null;
    if (reply?.status === 200) {
      const lists = asRecord(reply.body);
      const showRoom = nameFrom(asRecordList(lists.rooms), "id", (room) => `room ${asText(room.id)}`, (id) => `room ${id}`);
      const showPerson = nameFrom(asRecordList(lists.people), "key", (person) => asText(person.company) || asText(person.key), (key) => `${key}, not in the directory now`);
      const showAll = (showOne: ShowValue): ShowValue => (value) => (Array.isArray(value) && value.length ? value.map(showOne).join(", ") : "nobody");
      shows.roomId = (value) => (isEmpty(value) ? "no room" : showRoom(value));
      shows.rooms = (value) => (Array.isArray(value) && value.length ? value.map(showRoom).join(", ") : "every room");
      shows.attendees = shows.hosts = showAll(showPerson);
    }
  }
  return {
    labelOf: (field) => (shows[field] ? (LABELS[field] ?? field) : field),
    show: (field, value) => shows[field]?.(value) ?? null,
  };
}

export function describeTakeover(body: UnknownRecord, record: UnknownRecord | null, words: CardWords): string[] {
  const isTaken = record && !isEmpty(record.assigneeId) && !isEmpty(body.assignee_id) && record.assigneeId !== body.assignee_id;
  return isTaken ? [`This takes the ticket from ${words.show("assignee_id", record.assigneeId) ?? `hub user ${showName(asText(record.assigneeId))}`}.`] : [];
}
