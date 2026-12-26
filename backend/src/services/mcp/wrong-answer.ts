// report_wrong_answer: the person sees another number than the one the AI gave, so one IT ticket is filed in their name.
// Who and when come from the sign-in, never from what was typed. The same report on the same day gives the same ticket back.
import { and, count, eq, gte } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { Env } from "../../types";
import type { Ticket } from "../../db/schema";
import { announceNewTicket, createTicket } from "../tickets";
import { createTicketOnce, findTicketByIdempotencyKey } from "../ticket-meta";
import { sha256Hex } from "../crypto";
import { hubReporterId } from "../walk-in-reporter";
import { asText, type UnknownRecord } from "./coerce";
import { findMetric, matchMetrics } from "./metrics";

const SYSTEM_CODE = "IT";
const SOURCE_KIND = "mcp_error";
export const MOST_REPORTS_A_DAY = 20;
const DAY_MS = 86_400_000;

export const WRONG_ANSWER_TOOL = {
  name: "report_wrong_answer",
  title: "Report a wrong AI answer to IT",
  description:
    "Use when the person says a number or fact they see in the hub is different from the one you gave. First check the dates, filters and meaning with them (metric_definition). If it still disagrees, offer to report it, and call this only when they agree: it files one IT ticket in their name. Leave out names, phone numbers and passwords. Reporting the same thing again the same day gives the same ticket back.",
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string", description: "What the person asked, in a few words, without names or phone numbers" },
      ai_answer: { type: "string", description: "The number or fact you gave" },
      person_sees: { type: "string", description: "What the person sees instead" },
      where: { type: "string", description: "The page where they see it, e.g. Reports" },
      metric_id: { type: "string", description: "The number's id from metric_definition, if there is one" },
      tool: { type: "string", description: "The tool your answer came from, e.g. ticket_summary" },
    },
    required: ["question", "ai_answer", "person_sees"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

// Emails, passwords and keys, IC, phone and card numbers never belong in a ticket about a wrong number.
export function cleanTyped(value: unknown, most: number): string {
  return (typeof value === "number" ? String(value) : asText(value))
    .normalize("NFKC")
    .replace(/[^\s@]+@[^\s@]+/g, "[email]")
    .replace(/\b(password|passcode|pin|api key|token)\b\s*(?:is|[:=])\s*\S+/gi, "$1 [hidden]")
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, "[hidden]")
    .replace(/\+?\(?\d[\d\s()-]{6,}\d/g, (run) => (/^20\d{2}-\d{2}-\d{2}(\s*-?\s*20\d{2}-\d{2}-\d{2})?$/.test(run.trim()) ? run : "[number]"))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, most);
}

export type WrongAnswerReply = { ok: boolean; status: number; body: UnknownRecord | string; note: string; target: string; ticket: Ticket | null };
type Reporter = { id: number; name: string };

export async function fileWrongAnswer(env: Env, db: DB, reporter: Reporter, args: UnknownRecord, nowMs: number, waitUntil: (work: Promise<unknown>) => void): Promise<WrongAnswerReply> {
  const refuse = (status: number, message: string, note: string): WrongAnswerReply => ({ ok: false, status, body: message, note, target: WRONG_ANSWER_TOOL.name, ticket: null });
  const question = cleanTyped(args.question, 300);
  const aiAnswer = cleanTyped(args.ai_answer, 200);
  const personSees = cleanTyped(args.person_sees, 200);
  if (!question || !aiAnswer || !personSees) return refuse(400, "Give the question, the answer you gave (ai_answer) and what the person sees (person_sees).", "missing fields");

  const reporterExternalId = hubReporterId(reporter.id);
  const metric = findMetric(args.metric_id) ?? matchMetrics(question)[0] ?? null;
  const day = new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 10);
  const key = `wrong-answer:${(await sha256Hex([reporter.id, day, question.toLowerCase(), aiAnswer, personSees].join("|"))).slice(0, 48)}`;
  const { tickets } = schema;
  const [today] = await db
    .select({ filed: count() })
    .from(tickets)
    .where(and(eq(tickets.systemCode, SYSTEM_CODE), eq(tickets.sourceKind, SOURCE_KIND), eq(tickets.reporterExternalId, reporterExternalId), gte(tickets.createdAt, new Date(nowMs - DAY_MS).toISOString())));
  const findExisting = () => findTicketByIdempotencyKey(db, SYSTEM_CODE, key);
  if (Number(today?.filed ?? 0) >= MOST_REPORTS_A_DAY && !(await findExisting())) return refuse(429, `You have reported ${MOST_REPORTS_A_DAY} wrong answers in the last day. Tell IT the rest directly.`, "too many reports");

  const where = cleanTyped(args.where, 120);
  const tool = cleanTyped(args.tool, 60);
  const { ticket, isRepeat } = await createTicketOnce(key, {
    findExisting,
    create: () =>
      createTicket(env, db, {
        systemCode: SYSTEM_CODE,
        reporterExternalId,
        createdBy: { authorKind: "reporter", authorName: reporter.name, userId: reporter.id },
        fields: {
          title: `AI answer differs from the hub: ${metric ? metric.label : question}`.slice(0, 200),
          description: [
            "Reported from the AI Connector: the AI's answer and the hub do not agree.",
            `Asked: ${question}`,
            `The AI said: ${aiAnswer}`,
            `The person sees: ${personSees}`,
            ...(where ? [`Seen on: ${where}`] : []),
            ...(metric ? [`Number: ${metric.label} (${metric.id})`, `How it is counted: ${metric.howCounted}`] : []),
            ...(tool ? [`Tool used: ${tool}`] : []),
          ].join("\n"),
          type: "bug",
          priority: "medium",
          module: "mcp",
          reporter_name: reporter.name,
        },
        files: [],
        extras: { meta: null, sourceKind: SOURCE_KIND, idempotencyKey: key },
      }),
  });
  if (!isRepeat) waitUntil(announceNewTicket(env, ticket, reporter.id));
  return {
    ok: true,
    status: 200,
    note: isRepeat ? "already filed" : "filed",
    target: `${WRONG_ANSWER_TOOL.name} ${ticket.code}`,
    ticket: isRepeat ? null : ticket,
    body: {
      ticket: ticket.code,
      code: ticket.code,
      alreadyReported: isRepeat,
      message: isRepeat ? `This was already reported today as ${ticket.code}. Nothing new was filed.` : `Filed as ${ticket.code}. IT will check it.`,
    },
  };
}
