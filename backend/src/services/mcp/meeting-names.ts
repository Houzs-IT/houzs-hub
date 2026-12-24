// Staff say "the big room with Ben", not a room id and a directory key. A name that fits one record becomes its id;
// a name that fits several, or none, is asked back. Nothing is guessed: the card still shows who and where in full.
import { asRecord, asRecordList, asText, type UnknownRecord } from "./coerce.ts";
import { matchesByName } from "./ticket-filters.ts";
import { readRefusal } from "./write-actions.ts";

type Reply = { status: number; body: unknown };
type NamedChanges = { ok: true; changes: UnknownRecord } | { ok: false; text: string; status: number };

const MAX_CHOICES = 8;
const tidy = (value: unknown): string => asText(value).replace(/\s+/g, " ").trim();
const place = (parts: unknown[]): string => parts.map(asText).filter(Boolean).join(", ");
const describeRoom = (room: UnknownRecord): string => `${asText(room.name)} (${place([room.location, room.floor, `id ${asText(room.id)}`])})`;
const describePerson = (person: UnknownRecord): string => `${asText(person.name)} (${place([person.company, person.department, person.key])})`;

function pickOne(typed: string, records: UnknownRecord[], what: string, describe: (record: UnknownRecord) => string): { record: UnknownRecord } | { error: string } {
  const matches = matchesByName(records, typed);
  if (matches.length === 1) return { record: matches[0] };
  if (matches.length) {
    const more = matches.length > MAX_CHOICES ? ` and ${matches.length - MAX_CHOICES} more` : "";
    return { error: `"${typed.slice(0, 60)}" fits ${matches.length} ${what}: ${matches.slice(0, MAX_CHOICES).map(describe).join("; ")}${more}. Ask which one, then send the last part in the brackets.` };
  }
  const near = records.filter((record) => asText(record.name).toLowerCase().includes(typed.toLowerCase())).slice(0, MAX_CHOICES);
  const offer = near.length ? ` Names that only contain those letters: ${near.map(describe).join("; ")}. Ask before using one.` : "";
  return { error: `No ${what} called "${typed.slice(0, 60)}".${offer}` };
}

// "room" is a name; roomId and directory keys stay as they were sent, and are checked later like before.
export async function readMeetingNames(args: UnknownRecord, read: (path: string) => Promise<Reply>): Promise<NamedChanges> {
  const refuse = (text: string): NamedChanges => ({ ok: false, text, status: 400 });
  const typedRoom = tidy(args.room);
  if (typedRoom && args.roomId !== undefined) return refuse("Give either room or roomId, not both.");
  const changes: UnknownRecord = {};
  if (args.attendees !== undefined) changes.attendees = args.attendees;
  const typedPeople = Array.isArray(args.attendees) ? args.attendees.map(tidy) : [];
  if (typedRoom.toLowerCase() === "none") changes.roomId = null;
  const needsRoom = typedRoom !== "" && changes.roomId === undefined;
  // Every directory key has a colon ("IT:905"); a name does not need one.
  if (!needsRoom && typedPeople.every((typed) => typed.includes(":"))) return { ok: true, changes };

  const reply = await read("/api/v1/meetings/bootstrap");
  if (reply.status !== 200) return { ok: false, text: readRefusal(reply, "the meeting rooms and people"), status: reply.status };
  const lists = asRecord(reply.body);
  if (needsRoom) {
    const rooms = asRecordList(lists.rooms).filter((room) => room.active !== false);
    const byId = rooms.find((room) => asText(room.id) === typedRoom);
    const picked = byId ? { record: byId } : pickOne(typedRoom, rooms, "meeting rooms", describeRoom);
    if ("error" in picked) return refuse(picked.error);
    changes.roomId = Number(picked.record.id);
  }
  if (!typedPeople.length) return { ok: true, changes };
  const people = asRecordList(lists.people);
  const known = new Set(people.map((person) => asText(person.key)));
  const keys: string[] = [];
  for (const typed of typedPeople) {
    if (known.has(typed) || typed.includes(":")) keys.push(typed);
    else if (typed.toLowerCase() === "me") keys.push(asText(lists.me));
    else {
      const picked = pickOne(typed, people, "people in the meetings directory", describePerson);
      if ("error" in picked) return refuse(picked.error);
      keys.push(asText(picked.record.key));
    }
  }
  return { ok: true, changes: { ...changes, attendees: [...new Set(keys)] } };
}
