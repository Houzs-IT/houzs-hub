import { Hono, type Context } from "hono";
import { getMaintenance, type SwitchAnswer } from "../../../maintenance";
import { auditMany } from "../../../services/audit";
import { makeEmergencyCode, makeTesterCode } from "../../../services/maintenance/codes";
import { buildOverview } from "../../../services/maintenance/overview";
import { isMaintenanceOwner } from "../../../services/maintenance/owners";
import type { Note } from "../../../services/maintenance/switch-rules";
import { loadTwoStep } from "../../../services/two-step";
import type { DevApp } from "../../../types";
import { refuseOwnCode, refuseOwnPassword } from "./two-step";

const maintenance = new Hono<DevApp>();

const LONGEST_NOTE = 300;
const MINUTES = { least: 5, most: 24 * 60 };

type Body = Record<string, unknown>;
const readText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const readCodes = (value: unknown): string[] | "all" => (value === "all" ? "all" : Array.isArray(value) ? [...new Set(value.filter((code): code is string => typeof code === "string"))] : []);
const actorOf = (c: Context<DevApp>) => ({ id: c.get("user").id, name: c.get("user").name });

maintenance.use("*", async (c, next) => {
  if (c.get("viaMcp") || c.get("aiApproved")) return c.json({ error: "The maintenance switch is not available through the AI connector" }, 403);
  const isOwner = isMaintenanceOwner(c.env, c.get("user").id);
  const mayLook = c.req.method === "GET" && c.get("user").perms.some((perm) => perm === "health_view" || perm === "health_edit");
  if (!isOwner && !mayLook) return c.json({ error: "Only the people who may switch systems to maintenance can do this" }, 403);
  await next();
});

// A borrowed computer that is still signed in must not be enough to stop a whole company.
async function refuseUnproven(c: Context<DevApp>, body: Body) {
  const { row } = await loadTwoStep(c.get("db"), c.get("user").id);
  return row?.enabledAt ? refuseOwnCode(c, row, readText(body.code), "maintenance_refused") : refuseOwnPassword(c, readText(body.password), "maintenance_refused");
}

const readBody = async (c: Context<DevApp>): Promise<Body> => ((await c.req.json().catch(() => ({}))) ?? {}) as Body;

maintenance.get("/", async (c) => {
  const nowMs = Date.now();
  const { switches, checks, emergency } = await getMaintenance(c.env).readOverview();
  const { row } = await loadTwoStep(c.get("db"), c.get("user").id);
  return c.json({ now: new Date(nowMs).toISOString(), isOwner: isMaintenanceOwner(c.env, c.get("user").id), asksForCode: Boolean(row?.enabledAt), emergency, systems: buildOverview(switches, checks, nowMs) });
});

maintenance.get("/history", async (c) => c.json(await getMaintenance(c.env).readHistory(c.req.query("before")?.slice(0, 100) || null)));

// The switch keeps its own history; this copy puts it in the audit trail beside everything else.
async function answerSwitch(c: Context<DevApp>, answer: SwitchAnswer, action: string, details: object, reply: object = {}) {
  if (!answer.ok) return c.json({ error: answer.error }, 409);
  await auditMany(c, answer.codes.map((code) => ({ entity: "maintenance", entityId: code, action, after: details })));
  return c.json({ codes: answer.codes, ...reply });
}

maintenance.post("/close", async (c) => {
  const body = await readBody(c);
  const expectedMinutes = Number(body.expectedMinutes);
  const note: Note = { en: readText(body.noteEn), zh: readText(body.noteZh) };
  if (body.when !== "soon" && body.when !== "now") return c.json({ error: "Choose when it starts" }, 400);
  if (!Number.isInteger(expectedMinutes) || expectedMinutes < MINUTES.least || expectedMinutes > MINUTES.most) return c.json({ error: "How long it takes must be 5 minutes to 24 hours" }, 400);
  if (note.en.length > LONGEST_NOTE || note.zh.length > LONGEST_NOTE) return c.json({ error: `The note can have ${LONGEST_NOTE} characters at most` }, 400);
  const refusal = await refuseUnproven(c, body);
  if (refusal) return refusal;
  const tester = await makeTesterCode();
  const isNow = body.when === "now";
  const answer = await getMaintenance(c.env).closeSystems({ codes: readCodes(body.systems), isNow, expectedMinutes, note, testerHash: tester.hash, windowId: crypto.randomUUID() }, actorOf(c));
  return answerSwitch(c, answer, "close", { when: body.when, expectedMinutes, note }, { testerCode: tester.code });
});

maintenance.post("/reopen", async (c) => {
  const body = await readBody(c);
  const refusal = await refuseUnproven(c, body);
  if (refusal) return refusal;
  return answerSwitch(c, await getMaintenance(c.env).reopenSystems(readCodes(body.systems), actorOf(c)), "reopen", {});
});

maintenance.post("/tester-code", async (c) => {
  const body = await readBody(c);
  const refusal = await refuseUnproven(c, body);
  if (refusal) return refusal;
  const tester = await makeTesterCode();
  const answer = await getMaintenance(c.env).replaceTesterCode(readText(body.windowId), tester.hash, actorOf(c));
  return answerSwitch(c, answer, "tester_code", {}, { testerCode: tester.code });
});

maintenance.post("/emergency-code", async (c) => {
  const refusal = await refuseUnproven(c, await readBody(c));
  if (refusal) return refusal;
  const emergency = await makeEmergencyCode();
  await getMaintenance(c.env).setEmergencyCode(emergency.hash, actorOf(c));
  return answerSwitch(c, { ok: true, codes: ["ALL"] }, "emergency_code", {}, { emergencyCode: emergency.code });
});

export default maintenance;
