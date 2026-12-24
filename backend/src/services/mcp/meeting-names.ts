// Staff say "the big room with Ben", not a room id and a directory key. A name that fits one record becomes its id;
// a name that fits several, or none, is asked back. Nothing is guessed: the card still shows who and where in full.
import { asRecord, asRecordList, asText, type UnknownRecord } from "./coerce.ts";
import { quoteTyped } from "./card-text.ts";
import { hasWordsInOrder, matchesByName } from "./ticket-filters.ts";
import { readRefusal } from "./write-actions.ts";

type Reply = { status: number; body: unknown };
type NamedChanges = { ok: true; changes: UnknownRecord } | { ok: false; text: string; status: number };

const MAX_CHOICES = 8;
const tidy = (value: unknown): string => asText(value).replace(/\s+/g, " ").trim();
// Names and places were typed by someone, so they stand in quotes; the id or key to send back does not.
const place = (typed: unknown[], idToSend: string): string => [...typed.map(asText).filter(Boolean).map(quoteTyped), idToSend].join(", ");
const showKey = (key: string): string => (/^[A-Za-z0-9]+:[\w.@-]+$/.test(key) ? key : quoteTyped(key));
const describeRoom = (room: UnknownRecord): string => `${quoteTyped(room.name)} (${place([room.location, room.floor], `id ${Number(room.id)}`)})`;
const describePerson = (person: UnknownRecord): string => `${quoteTyped(person.name)} (${place([person.company, person.department], showKey(asText(person.key)))})`;

function pickOne(typed: string, matches: UnknownRecord[], records: UnknownRecord[], what: string, describe: (record: UnknownRecord) => string): { record: UnknownRecord } | { error: string } {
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
  if (typedRoom && tidy(args.roomId)) return refuse("Give either room or roomId, not both.");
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
    const named = matchesByName(rooms, typedRoom);
    // "2" or "id 2", as the question gives it back; a room called that comes first.
    const typedId = /^(?:id )?(\d+)$/i.exec(typedRoom)?.[1];
    const byId = named.length ? undefined : rooms.find((room) => asText(room.id) === typedId);
    const picked = byId ? { record: byId } : pickOne(typedRoom, named, rooms, "meeting rooms", describeRoom);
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
      // Someone called just "Dan" does not win over another Dan: inviting the wrong person cannot be called back.
      const picked = pickOne(typed, people.filter((person) => hasWordsInOrder(asText(person.name), typed)), people, "people in the meetings directory", describePerson);
      if ("error" in picked) return refuse(picked.error);
      keys.push(asText(picked.record.key));
    }
  }
  return { ok: true, changes: { ...changes, attendees: [...new Set(keys)] } };
}
