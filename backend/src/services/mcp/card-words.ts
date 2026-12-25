// How a card prints a value a person cannot read as stored: codes become the screens' words, ids become names, money and
// dates read as the screens show them, and lists are written out row by row. The proposal itself keeps the stored values.
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time.ts";
import { joinSentences, own, readCardValue, say, type CardValue, type Sentence } from "./card-text.ts";
import { asRecord, asRecordList, asText, type UnknownRecord } from "./coerce.ts";
import { findCodeWord, formatDay, formatHour, formatMoney, formatYesNo, labelField, WEEKDAY_NAMES } from "./staff-words.ts";
import type { CatalogEntry } from "./write-catalog.ts";

type Read = (path: string) => Promise<{ status: number; body: unknown }>;
type ShowValue = (value: unknown) => Sentence;
export type Side = "before" | "after";
export type CardWords = { labelOf: (field: string) => string; show: (field: string, value: unknown, side?: Side) => CardValue | null };

const BOOL_FIELDS = new Set(["active", "splitByUsage", "checkedByHand", "inUse"]);
const DAY_FIELDS = new Set(["checkedOn", "invoiceDate", "periodFrom", "periodTo", "txnDate", "repeatUntil", "until", "from", "to"]);
const MONEY_FIELDS = new Set(["amount", "total", "amountMyr"]);
const HOUR_FIELDS = new Set(["openFrom", "openTo", "open_from", "open_to", "from", "to"]);
const DAY_LIST_FIELDS = new Set(["days", "open_days"]);
// Row keys that only say which stored row it was: the routes ignore them.
const ROW_IDS = new Set(["id", "invoiceId"]);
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

type Lookups = { system: ShowValue | null; charge: ShowValue | null; account: ShowValue | null; line: ShowValue | null };
type Sides = { entity: string; currency: unknown };

function formatOne(field: string, value: unknown, sides: Sides, lookups: Lookups): Sentence | null {
  if (field === "billed" && value === "") return say`${own(findCodeWord("", "billed", "") ?? "")}`;
  if (isEmpty(value)) return null;
  const word = findCodeWord(sides.entity, field, value);
  if (word !== null) return say`${own(word)}`;
  if (BOOL_FIELDS.has(field)) {
    const answer = formatYesNo(value);
    if (answer !== null) return say`${own(answer)}`;
  }
  const day = DAY_FIELDS.has(field) ? formatDay(value) : null;
  if (day !== null) return say`${own(day)}`;
  if (MONEY_FIELDS.has(field)) {
    const money = formatMoney(value, field === "amountMyr" ? "MYR" : sides.currency);
    if (money !== null) return say`${own(money)}`;
  }
  if (field === "percent" && typeof value === "number") return say`${own(String(value))}%`;
  if (HOUR_FIELDS.has(field)) {
    const hour = formatHour(value);
    if (hour !== null) return say`${own(hour)}`;
  }
  if (field === "min" && typeof value === "number") return say`${own(String(value))} minutes`;
  if ((field === "systemCode" || field === "system_code") && lookups.system) return lookups.system(value);
  if (field === "chargeId" && lookups.charge) return lookups.charge(value);
  if (field === "accountId" && lookups.account) return lookups.account(value);
  if (field === "statementLineId" && lookups.line) return lookups.line(value);
  return Array.isArray(value) ? formatList(field, value, sides, lookups) : null;
}

// A reminder reads as one phrase: "10 minutes before, by Email, WhatsApp".
function formatReminder(row: UnknownRecord, sides: Sides, lookups: Lookups): Sentence | null {
  if (typeof row.min !== "number" || !Array.isArray(row.ch) || Object.keys(row).length > 2) return null;
  return say`${own(String(row.min))} minutes before, by ${formatList("ch", row.ch, sides, lookups)}`;
}

const formatRow = (row: UnknownRecord, sides: Sides, lookups: Lookups): Sentence =>
  formatReminder(row, sides, lookups) ??
  joinSentences(
    Object.entries(row)
      .filter(([key]) => !ROW_IDS.has(key))
      .map(([key, value]) => say`${own(labelField(key))} ${formatOne(key, value, sides, lookups) ?? (isEmpty(value) ? say`(empty)` : say`${typeof value === "object" ? JSON.stringify(value) : String(value)}`)}`),
  );

function formatList(field: string, list: readonly unknown[], sides: Sides, lookups: Lookups): Sentence {
  if (!list.length) return say`none`;
  if (DAY_LIST_FIELDS.has(field)) return joinSentences(list.map((day) => say`${own(WEEKDAY_NAMES[Number(day)] ?? String(Number(day)))}`));
  if (list.every((row) => row !== null && typeof row === "object" && !Array.isArray(row))) {
    return list.map((row, i) => say`${own(`${i + 1})`)} ${formatRow(asRecord(row), sides, lookups)}`).reduce((joined, row, i) => (i ? say`${joined}; ${row}` : row), say``);
  }
  return joinSentences(list.map((value) => formatOne(field === "ch" ? "ch" : "", value, sides, lookups) ?? say`${String(value)}`));
}

const needs = (body: UnknownRecord, record: UnknownRecord | null, ...fields: string[]): boolean => {
  const rows = [body, record ?? {}, ...asRecordList(body.lines), ...asRecordList(body.splits)];
  return rows.some((row) => fields.some((field) => !isEmpty(row[field])));
};

async function loadLookups(body: UnknownRecord, record: UnknownRecord | null, read: Read): Promise<Lookups> {
  const lookups: Lookups = { system: null, charge: null, account: null, line: null };
  if (needs(body, record, "systemCode", "system_code", "splits")) {
    const reply = await read("/api/v1/dev/systems");
    if (reply.status === 200) {
      const systems = asRecordList(asRecord(reply.body).systems);
      lookups.system = (code) => {
        const system = systems.find((candidate) => asText(candidate.code) === asText(code));
        return system?.name ? say`${asText(system.name)}` : say`${asText(code)}`;
      };
    }
  }
  if (needs(body, null, "chargeId", "accountId", "statementLineId")) {
    const reply = await read("/api/v1/dev/billing");
    if (reply.status === 200) {
      const billing = asRecord(reply.body);
      const find = (list: unknown, id: unknown) => asRecordList(list).find((row) => Number(row.id) === Number(id));
      lookups.charge = (id) => {
        const charge = find(billing.charges, id);
        const name = [charge?.vendor, charge?.serviceType || charge?.plan].map(asText).filter(Boolean).join(" ");
        return name ? say`${name} (number ${own(String(Number(id)))})` : say`number ${own(String(Number(id)))}`;
      };
      lookups.account = (id) => {
        const account = find(billing.accounts, id);
        return account?.name ? say`${asText(account.name)}` : say`number ${own(String(Number(id)))}`;
      };
      lookups.line = (id) => {
        const line = find(billing.lines, id);
        return line ? say`${own(formatDay(line.txnDate) ?? "")} ${asText(line.description)} ${own(formatMoney(line.amountMyr, "MYR") ?? "")}` : say`number ${own(String(Number(id)))}`;
      };
    }
  }
  return lookups;
}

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
  const lookups = await loadLookups(body, record, read);
  return {
    labelOf: labelField,
    show: (field, value, side = "after") => {
      const named = shows[field]?.(value);
      if (named) return named;
      const currency = side === "before" ? record?.currency : (body.currency ?? record?.currency);
      const sentence = formatOne(field, value, { entity: entry.entity, currency }, lookups);
      return sentence ? { said: sentence } : null;
    },
  };
}

export function describeTakeover(body: UnknownRecord, record: UnknownRecord | null, words: CardWords): Sentence[] {
  const isTaken = record && !isEmpty(record.assigneeId) && !isEmpty(body.assignee_id) && record.assigneeId !== body.assignee_id;
  if (!isTaken) return [];
  const holder = words.show("assignee_id", record.assigneeId);
  return [say`This takes the ticket from ${holder && "said" in holder ? holder.said : say`hub user ${own(String(Number(record.assigneeId)))}`}.`];
}
