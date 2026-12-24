// Reads the filters the AI sends to the ticket tools. A value the hub does not know is refused with the valid ones:
// dropping it would answer with everyone's tickets, or with zero.
import { TICKET_PRIORITIES, TICKET_STATUSES, TICKET_TYPES } from "../../db/schema.ts";
import { asRecord, asRecordList, asText, type UnknownRecord } from "./coerce.ts";

type Refused = { error: string };
type ReadReply = { ok: true; value: unknown } | { ok: false; status: number; message: string };
export type FilterReader = (path: string) => Promise<ReadReply>;
export type SystemFilter = { codes: string[]; labels: string[] };
export type PersonMatch = { id: number | null; name: string };

const splitList = (value: unknown): string[] =>
  asText(value).split(",").map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean);
export const isBlank = (value: unknown): boolean => splitList(value).length === 0;
const quoteShort = (value: string): string => `"${value.length > 60 ? `${value.slice(0, 60)}...` : value}"`;

const FINISHED_STATUSES = ["resolved", "closed", "rejected"];
export const OPEN_STATUSES: string[] = TICKET_STATUSES.filter((status) => !FINISHED_STATUSES.includes(status));

const PRIORITY_WORDS: Record<string, string> = { urgent: "high" };
const STATUS_WORDS: Record<string, string> = { waiting: "waiting_reporter", done: "resolved" };

function readChoices(label: string, value: unknown, allowed: readonly string[], words: Record<string, string> = {}): string[] | Refused {
  const choices: string[] = [];
  for (const part of splitList(value)) {
    const typed = part.toLowerCase().replace(/[\s-]+/g, "_");
    const choice = words[typed] ?? typed;
    if (!allowed.includes(choice)) return { error: `${label} ${quoteShort(part)} is not one the hub knows, so nothing was looked up. ${label} is one or more of: ${allowed.join(", ")}.` };
    choices.push(choice);
  }
  return [...new Set(choices)];
}

function readStatuses(value: unknown): string | Refused {
  const statuses = readChoices("Status", value, ["active", "all", ...TICKET_STATUSES], STATUS_WORDS);
  if ("error" in statuses) return statuses;
  if (statuses.includes("all")) return "all";
  if (statuses.length < 2 || !statuses.includes("active")) return statuses.join(",");
  return [...new Set(statuses.flatMap((status) => (status === "active" ? OPEN_STATUSES : [status])))].join(",");
}

// Everyday names that are neither the code nor the hub's own name for the system.
const SYSTEM_WORDS: Record<string, string> = {
  houzscentury: "HC", theconts: "CONTS", conts: "CONTS", hris: "HR", hrms: "HR", houzshr: "HR", houzshrms: "HR", carrespos: "CPOS",
};
const squash = (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const dropKind = (value: string): string => squash(value.replace(/\b(erp|pos system|pos|system|sistem)\s*$/i, "").replace(/系统$/u, ""));

function matchSystem(typed: string, systems: UnknownRecord[]): UnknownRecord | undefined {
  const byCode = (code: string) => systems.find((system) => asText(system.code).toUpperCase() === code.toUpperCase());
  const exact = byCode(typed) ?? systems.find((system) => squash(asText(system.name)) === squash(typed));
  if (exact) return exact;
  const everyday = SYSTEM_WORDS[squash(typed)] ?? SYSTEM_WORDS[dropKind(typed)];
  if (everyday) return byCode(everyday);
  const short = dropKind(typed);
  if (!short) return undefined;
  if (byCode(short)) return byCode(short);
  const named = systems.filter((system) => dropKind(asText(system.name)) === short);
  return named.length === 1 ? named[0] : undefined;
}

const labelSystem = (system: UnknownRecord): string => `${asText(system.code)} (${asText(system.name)})`;

export function resolveSystem(typed: string, systems: UnknownRecord[]): { system: UnknownRecord } | Refused {
  const system = matchSystem(typed, systems);
  return system ? { system } : { error: `No system called ${quoteShort(typed)}. Systems: ${systems.map(labelSystem).join(", ") || "none"}.` };
}

export async function readSystemFilter(value: unknown, read: FilterReader): Promise<SystemFilter | (Refused & { status?: number })> {
  const typedSystems = splitList(value);
  if (!typedSystems.length) return { codes: [], labels: [] };
  const reply = await read("/api/v1/dev/systems");
  if (!reply.ok) return { error: reply.message, status: reply.status };
  const systems = asRecordList(asRecord(reply.value).systems);
  const matches = new Map<string, string>();
  for (const typed of typedSystems) {
    const resolved = resolveSystem(typed, systems);
    if ("error" in resolved) return resolved;
    matches.set(asText(resolved.system.code), labelSystem(resolved.system));
  }
  return { codes: [...matches.keys()], labels: [...matches.values()] };
}

const listPeople = (people: UnknownRecord[]): string => people.slice(0, 8).map((person) => `${asText(person.name)} (id ${asText(person.id)})`).join(", ");
const splitWords = (value: string): string[] => value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function hasWordsInOrder(name: string, typed: string): boolean {
  const nameWords = splitWords(name);
  const typedWords = splitWords(typed);
  return typedWords.length > 0 && nameWords.some((_word, start) => typedWords.every((word, offset) => nameWords[start + offset] === word));
}

// Whole words only: "Ali" is never Khalid. The exact name wins over a longer one holding it.
export function matchesByName(records: UnknownRecord[], typed: string): UnknownRecord[] {
  const exact = records.filter((record) => asText(record.name).toLowerCase() === typed.toLowerCase());
  return exact.length ? exact : records.filter((record) => hasWordsInOrder(asText(record.name), typed));
}

// A match inside a word is offered back as a question.
export function resolvePerson(raw: unknown, people: UnknownRecord[], meId: number): PersonMatch | Refused {
  const typed = asText(raw).replace(/\s+/g, " ").trim();
  const lowered = typed.toLowerCase();
  if (lowered === "me") {
    const signedInPerson = people.find((person) => Number(person.id) === meId);
    return { id: meId, name: signedInPerson ? asText(signedInPerson.name) : "me" };
  }
  if (["none", "nobody", "unassign", "unassigned"].includes(lowered)) return { id: null, name: "nobody" };
  if (/^\d{1,9}$/.test(typed)) {
    const person = people.find((candidate) => Number(candidate.id) === Number(typed));
    return person ? { id: Number(person.id), name: asText(person.name) } : { error: `No active hub user with id ${typed}.` };
  }
  const matches = matchesByName(people, typed);
  if (matches.length === 1) return { id: Number(matches[0].id), name: asText(matches[0].name) };
  if (matches.length > 1) return { error: `${quoteShort(typed)} matches ${matches.length} people: ${listPeople(matches)}. Ask which one, then give the id.` };
  const near = lowered ? people.filter((person) => asText(person.name).toLowerCase().includes(lowered)) : [];
  const nearNote = near.length ? ` Names that only contain those letters: ${listPeople(near)}. Ask the person before using one.` : "";
  return { error: `No active hub user matches ${quoteShort(typed)}.${nearNote}` };
}

async function readAssignees(value: unknown, read: FilterReader, meId: number): Promise<{ tokens: string[]; labels: string[] } | (Refused & { status?: number })> {
  const typedPeople = splitList(value);
  if (!typedPeople.length) return { tokens: [], labels: [] };
  const needsNames = typedPeople.some((typed) => !["me", "none"].includes(typed.toLowerCase()));
  const reply: ReadReply = needsNames ? await read("/api/v1/dev/users") : { ok: true, value: { users: [] } };
  if (!reply.ok) return { error: reply.message, status: reply.status };
  const people = asRecordList(asRecord(reply.value).users);
  const tokens: string[] = [];
  const labels: string[] = [];
  for (const typed of typedPeople) {
    const person = resolvePerson(typed, people, meId);
    // Someone who left keeps their old tickets, and only their id still finds them.
    if ("error" in person) {
      if (!/^\d{1,9}$/.test(typed)) return person;
      tokens.push(typed);
      labels.push(`id ${typed} (not an active hub user)`);
      continue;
    }
    tokens.push(person.id === null ? "none" : String(person.id));
    labels.push(person.id === null ? "nobody (unassigned)" : person.id === meId ? "me" : `${person.name} (id ${person.id})`);
  }
  return { tokens: [...new Set(tokens)], labels: [...new Set(labels)] };
}

export type TicketFilters = { status: string; priority: string; system: string; type: string; assignee: string };
export type ReadFilters = { query: TicketFilters; filtersUsed: Record<string, string> } | (Refused & { status?: number });

export async function readTicketFilters(args: UnknownRecord, read: FilterReader, meId: number): Promise<ReadFilters> {
  const status = readStatuses(args.status);
  if (typeof status !== "string") return status;
  const priority = readChoices("Priority", args.priority, TICKET_PRIORITIES, PRIORITY_WORDS);
  if ("error" in priority) return priority;
  const type = readChoices("Type", args.type, TICKET_TYPES);
  if ("error" in type) return type;
  const [system, assignee] = await Promise.all([readSystemFilter(args.system, read), readAssignees(args.assignee, read, meId)]);
  if ("error" in system) return system;
  if ("error" in assignee) return assignee;
  const query = { status, priority: priority.join(","), system: system.codes.join(","), type: type.join(","), assignee: assignee.tokens.join(",") };
  const used = { status, priority: query.priority, system: system.labels.join(", "), type: query.type, assignee: assignee.labels.join(", ") };
  return { query, filtersUsed: Object.fromEntries(Object.entries(used).filter(([, label]) => label !== "")) };
}

// What GET /dev/tickets and its digest read from the address; any other name would be ignored without a word.
const READ_BY_PATH: Record<string, string[]> = {
  "/api/v1/dev/tickets": ["status", "priority", "system", "type", "assignee", "reporter", "q", "sort", "dir", "page", "page_size", "snippets"],
  "/api/v1/dev/tickets/digest": ["from", "to", "system", "limit"],
};

// The filters of a direct read, checked the same way as the quick answers. A path with no list here is passed on as it is.
export async function readDirectQuery(path: string, query: UnknownRecord, read: FilterReader, meId: number): Promise<{ query: UnknownRecord } | (Refused & { status?: number })> {
  const known = READ_BY_PATH[path];
  if (!known) return { query };
  const unknownNames = Object.keys(query).filter((name) => !known.includes(name));
  if (unknownNames.length) return { error: `This list has no filter called ${unknownNames.map(quoteShort).join(", ")}, so nothing was looked up. Filters: ${known.join(", ")}.` };
  if (path.endsWith("/digest")) {
    const system = await readSystemFilter(query.system, read);
    return "error" in system ? system : { query: { ...query, system: system.codes.join(",") } };
  }
  const asked = await readTicketFilters(query, read, meId);
  return "error" in asked ? asked : { query: { ...query, ...asked.query } };
}

export function readWholeNumber(label: string, value: unknown, fallback: number, most: number): number | Refused {
  if (value === undefined || value === null || value === "") return fallback;
  const typed = Number(value);
  if (!Number.isInteger(typed) || typed < 0) return { error: `${label} is a whole number, 0 or more.` };
  return Math.min(most, typed);
}
