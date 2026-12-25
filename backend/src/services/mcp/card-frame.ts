// What stands round the field rows of a card: its first line (the action and the record by the name staff use), which
// company or system it is in, and the closing line saying that nothing is saved and what to do.
import { own, say, type Sentence } from "./card-text.ts";
import type { CardWords } from "./card-words.ts";
import { asRecord, asRecordList, asText, type UnknownRecord } from "./coerce.ts";
import { formatDay, formatMoney, nameAction } from "./staff-words.ts";
import type { CatalogEntry } from "./write-catalog.ts";

// A number or code of plain characters reads as the hub's own word; anything else is shown as typed.
const showIds = (ids: string) => (/^[\w./-]+$/.test(ids) ? own(ids) : ids);

// The page's own heading, so the person knows what to look for.
export const APPROVALS_PLACE = "IT Hub > AI Connector > AI actions waiting for your approval";

export type Subject = {
  entry: CatalogEntry;
  ids: string;
  params: Readonly<Record<string, string>>;
  record: UnknownRecord | null;
  body: UnknownRecord;
  words: CardWords;
};

const joinNames = (...names: unknown[]): string => names.map(asText).filter(Boolean).join(" ");

function describeMeeting({ record, body, words }: Subject): Sentence | null {
  const title = asText(record?.title ?? body.title);
  const start = words.show("start", record?.start ?? body.start);
  if (!title) return null;
  return start && "said" in start ? say`${title}, ${start.said}` : say`${title}`;
}

function describeStatementLine({ record, body }: Subject): Sentence | null {
  const line = record ?? body;
  const parts = [formatDay(line.txnDate), formatMoney(line.amountMyr, "MYR")];
  const description = asText(line.description);
  if (!parts[0]) return null;
  return description ? say`${own(parts[0])}, ${description}, ${own(parts[1] ?? "")}` : say`${own(parts[0])}, ${own(parts[1] ?? "")}`;
}

function describeByName({ entry, ids, record, body }: Subject): Sentence | null {
  const source = record ?? body;
  if (entry.entity === "ticket") {
    const title = asText(source.title);
    if (!record) return title ? say`${title}` : null;
    return title ? say`${showIds(ids)} (${title})` : say`${showIds(ids)}`;
  }
  if (entry.entity === "charge") {
    const name = joinNames(source.vendor, source.serviceType || source.plan);
    return name ? say`${name}` : null;
  }
  if (entry.entity === "invoice") {
    const number = asText(source.invoiceNo);
    return number ? say`${number} from ${asText(source.vendor)}` : null;
  }
  if (entry.entity === "card") {
    const nickname = asText(source.nickname);
    const last4 = asText(source.last4);
    if (!nickname) return null;
    return last4 ? say`${nickname} (last 4 digits ${showIds(last4)})` : say`${nickname}`;
  }
  if (entry.entity === "workspace") return say`${joinNames(body.vendor, body.workspaceId)}`;
  const name = asText(source.name) || asText(source.ref);
  return name ? say`${name}` : null;
}

function describeSubject(subject: Subject): Sentence | null {
  const { entry, ids } = subject;
  if (["notification", "meeting_notification", "usage"].includes(entry.entity) || entry.id === "meetings_meet_link" || entry.id === "tickets_reorder" || entry.id === "health_check_now") return null;
  const lines = asRecordList(subject.body.lines);
  if (entry.id === "billing_lines_bulk") return say`${own(String(lines.length))} lines`;
  const named = entry.entity === "meeting" ? describeMeeting(subject) : entry.entity === "statement_line" ? describeStatementLine(subject) : describeByName(subject);
  if (named) return named;
  return ids ? say`ID ending ${showIds(ids.slice(-6))}` : null;
}

export function describeTitle(subject: Subject): Sentence {
  const { entry, params, record } = subject;
  const action = entry.id === "meetings_start_end" ? (params.act === "end" ? "End meeting" : "Start meeting") : nameAction(entry.id);
  const named = describeSubject(subject);
  if (!named) return say`${own(action)}`;
  return record && entry.kind !== "create" ? say`${own(action)} ${named}` : say`${own(action)}: ${named}`;
}

// Which system or company the record belongs to, unless the change itself already shows it.
export function describeOwner(entry: CatalogEntry, record: UnknownRecord | null, body: UnknownRecord, words: CardWords): Sentence[] {
  if (!record) return [];
  if (entry.entity === "ticket" && asText(record.systemCode) && body.system_code === undefined) {
    const system = words.show("systemCode", record.systemCode);
    return [say`System: ${system && "said" in system ? system.said : say`${asText(record.systemCode)}`}`];
  }
  const company = asText(asRecord(record).company) || asText(asRecord(record).companies);
  return company && body.company === undefined && body.companies === undefined ? [say`Company: ${company}`] : [];
}

const NOTHING_SAVED = "Nothing is saved yet.";

export function describeClosing(isHighRisk: boolean, hoursToApprove: number): string {
  return isHighRisk
    ? `${NOTHING_SAVED} This is a high-risk change: say yes here, then open ${APPROVALS_PLACE} and click Approve (within ${hoursToApprove} hours).`
    : `${NOTHING_SAVED} Say yes here to do it.`;
}

// What a decided card still says: its rows, without the heading the page shows above them and the closing line that asked for a yes.
export const readCardRows = (summary: string): string =>
  summary.includes(`\n${NOTHING_SAVED}`)
    ? summary
        .split("\n")
        .slice(1)
        .filter((line) => !line.startsWith(NOTHING_SAVED))
        .join("\n")
    : summary;
