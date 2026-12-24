// How a card prints a value a person cannot read as stored: staff and room numbers become names, and meeting times are
// shown in Malaysia time. The proposal itself keeps the stored values.
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time.ts";
import { joinSentences, own, readCardValue, say, type CardValue, type Sentence } from "./card-text.ts";
import { asRecord, asRecordList, asText, type UnknownRecord } from "./coerce.ts";
import type { CatalogEntry } from "./write-catalog.ts";

type Read = (path: string) => Promise<{ status: number; body: unknown }>;
type ShowValue = (value: unknown) => Sentence;
export type CardWords = { labelOf: (field: string) => string; show: (field: string, value: unknown) => CardValue | null };

const LABELS: Record<string, string> = { assignee_id: "Assignee", assigneeId: "Assignee", start: "Start", end: "End", roomId: "Room", rooms: "Rooms", attendees: "People", hosts: "Hosts" };
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/;

export const readMoment = (value: unknown): number | null => {
  const time = typeof value === "string" && MOMENT.test(value) ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? null : time;
};

const SECOND_FORMAT = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: "UTC" });
const DAY_FORMAT = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const HOUR_FORMAT = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
function showMoment(value: unknown): CardValue {
  const time = readMoment(value);
  if (time === null) return readCardValue(value);
  const local = new Date(time + MALAYSIA_UTC_OFFSET_MS);
  return { said: say`${own(DAY_FORMAT.format(local))}, ${own((time % 60_000 ? SECOND_FORMAT : HOUR_FORMAT).format(local))} (Malaysia time)` };
}

// Two rows with the same name are told apart by what is added in brackets, and by their key when that is the same too.
function nameFrom(rows: readonly UnknownRecord[], key: string, tellApart: (row: UnknownRecord) => Sentence, missing: (id: ReturnType<typeof own> | string) => Sentence): ShowValue {
  const isSame = (left: Sentence, right: Sentence) => JSON.stringify(left) === JSON.stringify(right);
  return (id) => {
    const row = rows.find((candidate) => asText(candidate[key]) === asText(id));
    // A plain number is only a number; any other key is shown as typed.
    if (!row) return missing(/^\d+$/.test(asText(id)) ? own(asText(id)) : asText(id));
    const name = asText(row.name);
    const namesakes = rows.filter((candidate) => candidate !== row && asText(candidate.name) === name);
    if (!namesakes.length) return say`${name}`;
    const isTold = namesakes.every((namesake) => !isSame(tellApart(namesake), tellApart(row)));
    const rowKey = say`${asText(row[key])}`;
    return say`${name} (${isTold || isSame(tellApart(row), rowKey) ? tellApart(row) : say`${tellApart(row)}, ${rowKey}`})`;
  };
}

const isEmpty = (value: unknown): boolean => value === null || value === undefined || value === "";

export async function loadCardWords(entry: CatalogEntry, body: UnknownRecord, record: UnknownRecord | null, read: Read): Promise<CardWords> {
  const shows: Record<string, (value: unknown) => CardValue> = {};
  if (body.assignee_id !== undefined || (entry.id === "tickets_pickup" && !isEmpty(record?.assigneeId))) {
    const reply = await read("/api/v1/dev/users");
    if (reply.status === 200) {
      const showUser = nameFrom(asRecordList(asRecord(reply.body).users), "id", (user) => say`id ${own(String(Number(user.id)))}`, (id) => say`hub user ${id}, no longer active`);
      shows.assignee_id = shows.assigneeId = (value) => ({ said: isEmpty(value) ? say`nobody` : showUser(value) });
    }
  }
  if (entry.module === "meetings" && ["meeting", "meeting_link"].includes(entry.entity)) {
    if (entry.entity === "meeting") shows.start = shows.end = showMoment;
    const isNamed = ["roomId", "rooms", "attendees", "hosts"].some((field) => body[field] !== undefined || (record !== null && !isEmpty(record[field])));
    const reply = isNamed ? await read("/api/v1/meetings/bootstrap") : null;
    if (reply?.status === 200) {
      const lists = asRecord(reply.body);
      const showRoom = nameFrom(asRecordList(lists.rooms), "id", (room) => say`room ${own(String(Number(room.id)))}`, (id) => say`room ${id}, no longer listed`);
      const showPerson = nameFrom(asRecordList(lists.people), "key", (person) => say`${asText(person.company) || asText(person.key)}`, (key) => say`${key}, not in the directory now`);
      const showAll = (showOne: ShowValue, none: Sentence) => (value: unknown): CardValue => ({ said: Array.isArray(value) && value.length ? joinSentences(value.map(showOne)) : none });
      shows.roomId = (value) => ({ said: isEmpty(value) ? say`no room` : showRoom(value) });
      shows.rooms = showAll(showRoom, say`every room`);
      shows.attendees = shows.hosts = showAll(showPerson, say`nobody`);
    }
  }
  return {
    labelOf: (field) => (shows[field] ? (LABELS[field] ?? field) : field),
    show: (field, value) => shows[field]?.(value) ?? null,
  };
}

export function describeTakeover(body: UnknownRecord, record: UnknownRecord | null, words: CardWords): Sentence[] {
  const isTaken = record && !isEmpty(record.assigneeId) && !isEmpty(body.assignee_id) && record.assigneeId !== body.assignee_id;
  if (!isTaken) return [];
  const holder = words.show("assignee_id", record.assigneeId);
  return [say`This takes the ticket from ${holder && "said" in holder ? holder.said : say`hub user ${own(String(Number(record.assigneeId)))}`}.`];
}
