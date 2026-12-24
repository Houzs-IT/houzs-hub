// An argument a tool does not know is refused by name. Passing over it would answer a different question than the one asked.
import { clip } from "./write-actions.ts";
import type { UnknownRecord } from "./coerce.ts";

type Tool = { name: string; inputSchema: UnknownRecord };

const TICKET_NAMES = { id: "code" };
const MEETING_NAMES = { meetingId: "id" };
// Second names the tools have always read, now declared: [tool][second name] = the name it stands for.
const SECOND_NAMES: Record<string, Record<string, string>> = {
  search: { q: "query" },
  get_document: { code: "number" },
  propose_ticket: { system_code: "system", reporter_name: "reporterName" },
  propose_ticket_comment: { ...TICKET_NAMES, comment: "body" },
  propose_ticket_update: TICKET_NAMES,
  propose_ticket_priority: TICKET_NAMES,
  propose_ticket_pickup: TICKET_NAMES,
  propose_meeting_change: MEETING_NAMES,
  propose_meeting_cancel: MEETING_NAMES,
  propose_meeting_start_end: MEETING_NAMES,
};

const propertiesOf = (tool: Tool): UnknownRecord => (tool.inputSchema.properties ?? {}) as UnknownRecord;

export function declareSecondNames<T extends Tool>(tool: T): T {
  const secondNames = Object.hasOwn(SECOND_NAMES, tool.name) ? SECOND_NAMES[tool.name] : {};
  const properties = { ...propertiesOf(tool) };
  for (const [secondName, name] of Object.entries(secondNames)) properties[secondName] = { ...(properties[name] as UnknownRecord), description: `Same as ${name}.` };
  return { ...tool, inputSchema: { ...tool.inputSchema, properties } };
}

const isGiven = (value: unknown): boolean => value !== undefined && value !== null && value !== "";

export function refuseUnknownArguments(tool: Tool, args: UnknownRecord): string | null {
  const properties = propertiesOf(tool);
  const unknown = Object.keys(args).filter((name) => isGiven(args[name]) && !Object.hasOwn(properties, name));
  if (!unknown.length) return null;
  const known = Object.keys(properties);
  return `${tool.name} does not take ${unknown.slice(0, 5).map((name) => `"${clip(name, 40)}"`).join(", ")}, so nothing was read or changed. It takes ${known.length ? known.join(", ") : "no arguments"}.`;
}
