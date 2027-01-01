import { Hono, type Context } from "hono";
import { getMaintenance, type ShownPlan, type ShownWindow, type SwitchAnswer } from "../../../maintenance";
import { auditMany } from "../../../services/audit";
import { BAD_TIMES } from "../../../services/maintenance/bad-times";
import { makeEmergencyCode, makeTesterCode } from "../../../services/maintenance/codes";
import { buildOverview, buildPlans } from "../../../services/maintenance/overview";
import { isMaintenanceOwner } from "../../../services/maintenance/owners";
import { findSystem } from "../../../services/maintenance/systems";
import { loadTwoStep } from "../../../services/two-step";
import type { DevApp } from "../../../types";
import { refuseOwnCode, refuseOwnPassword } from "./two-step";

const maintenance = new Hono<DevApp>();

const LONGEST_NOTE = 300;
const MINUTES = { least: 5, most: 24 * 60 };
const NOTICE_DAYS = [1, 3, 7];
const PRESS_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

type Body = Record<string, unknown>;
const readText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const readCodes = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((code): code is string => typeof code === "string" && findSystem(code) !== undefined))] : []);
const readInstant = (value: unknown): string => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : "");
// The window or plan that the page showed when the button was pressed.
const readWindow = (body: Body): ShownWindow => ({ code: readText(body.system), windowId: readText(body.windowId) });
const readPlan = (body: Body): ShownPlan => ({ id: readText(body.planId), version: Number(body.version) });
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
  const { switches, checks, plans, emergency } = await getMaintenance(c.env).readOverview();
  const { row } = await loadTwoStep(c.get("db"), c.get("user").id);
  return c.json({
    now: new Date(nowMs).toISOString(), isOwner: isMaintenanceOwner(c.env, c.get("user").id), asksForCode: Boolean(row?.enabledAt), emergency,
    systems: buildOverview(switches, checks, nowMs), plans: buildPlans(plans), badTimes: BAD_TIMES,
  });
});

// Asked before somebody opens a system by hand, so they know whether staff will get anywhere.
maintenance.get("/database", async (c) => {
  const code = c.req.query("system") ?? "";
  if (!findSystem(code)) return c.json({ error: "That system is not on the page." }, 404);
  return c.json({ isAnswering: await getMaintenance(c.env).isDatabaseAnswering(code) });
});

maintenance.get("/history", async (c) => c.json(await getMaintenance(c.env).readHistory(c.req.query("before")?.slice(0, 100) || null)));

// The switch keeps its own history; this copy puts it in the audit trail beside everything else.
async function answerSwitch(c: Context<DevApp>, answer: SwitchAnswer, action: string, details: object, reply: object = {}) {
  if (!answer.ok) return c.json({ error: answer.error }, 409);
  await auditMany(c, answer.codes.map((code) => ({ entity: "maintenance", entityId: code, action, after: details })));
  return c.json({ codes: answer.codes, ...reply });
}

const readNote = (body: Body) => readText(body.note);
const refuseNote = (note: string): string | null => (note.length > LONGEST_NOTE ? `The note can have ${LONGEST_NOTE} characters at most` : null);

maintenance.post("/close", async (c) => {
  const body = await readBody(c);
  const expectedMinutes = Number(body.expectedMinutes);
  const note = readNote(body);
  const isPlanned = body.planId !== undefined;
  if (body.when !== "soon" && body.when !== "now") return c.json({ error: "Choose when it starts" }, 400);
  if (!PRESS_ID.test(readText(body.pressId))) return c.json({ error: "Load the page again and try once more" }, 400);
  if (!isPlanned && (!Number.isInteger(expectedMinutes) || expectedMinutes < MINUTES.least || expectedMinutes > MINUTES.most)) return c.json({ error: "How long it takes must be 5 minutes to 24 hours" }, 400);
  const noteRefusal = refuseNote(note);
  if (noteRefusal) return c.json({ error: noteRefusal }, 400);
  const refusal = await refuseUnproven(c, body);
  if (refusal) return refusal;
  const tester = await makeTesterCode();
  const request = { codes: readCodes(body.systems), isNow: body.when === "now", expectedMinutes, note, opensItself: body.opensItself === true, testerHash: tester.hash, windowId: readText(body.pressId) };
  const answer = await getMaintenance(c.env).closeSystems(request, actorOf(c), body.isBadTimeAccepted === true, isPlanned ? readPlan(body) : null);
  return answerSwitch(c, answer, "close", { when: body.when, ...(isPlanned ? { planned: true } : { expectedMinutes, opensItself: request.opensItself, note }) }, { testerCode: tester.code });
});

maintenance.post("/plan", async (c) => {
  const body = await readBody(c);
  const noticeDays = Number(body.noticeDays);
  const note = readNote(body);
  const isChange = body.version !== undefined;
  if (!PRESS_ID.test(readText(body.planId))) return c.json({ error: "Load the page again and try once more" }, 400);
  if (!NOTICE_DAYS.includes(noticeDays)) return c.json({ error: "Choose how many days before staff are told" }, 400);
  if (!readInstant(body.startsAt) || !readInstant(body.expectedEndAt)) return c.json({ error: "Fill in both dates and times" }, 400);
  const noteRefusal = refuseNote(note);
  if (noteRefusal) return c.json({ error: noteRefusal }, 400);
  const refusal = await refuseUnproven(c, body);
  if (refusal) return refusal;
  const request = { id: readText(body.planId), codes: readCodes(body.systems), startsAt: readInstant(body.startsAt), expectedEndAt: readInstant(body.expectedEndAt), noticeDays, note, opensItself: body.opensItself === true };
  const answer = await getMaintenance(c.env).savePlan(request, isChange ? Number(body.version) : null, actorOf(c), body.isBadTimeAccepted === true);
  const { startsAt, expectedEndAt, opensItself } = request;
  return answerSwitch(c, answer, isChange ? "plan_change" : "plan", { startsAt, expectedEndAt, noticeDays, opensItself, note });
});

maintenance.post("/cancel-plan", async (c) => {
  const body = await readBody(c);
  const refusal = await refuseUnproven(c, body);
  if (refusal) return refusal;
  return answerSwitch(c, await getMaintenance(c.env).cancelPlan(readPlan(body), actorOf(c)), "plan_cancel", {});
});

maintenance.post("/reopen", async (c) => {
  const body = await readBody(c);
  const refusal = await refuseUnproven(c, body);
  if (refusal) return refusal;
  return answerSwitch(c, await getMaintenance(c.env).reopenSystem(readWindow(body), actorOf(c)), "reopen", {});
});

maintenance.post("/change-end", async (c) => {
  const body = await readBody(c);
  const minutes = Number(body.minutes);
  const at = readInstant(body.expectedEndAt);
  if (!at && !(Number.isInteger(minutes) && minutes >= MINUTES.least && minutes <= MINUTES.most)) return c.json({ error: "Choose the new finish" }, 400);
  const refusal = await refuseUnproven(c, body);
  if (refusal) return refusal;
  const end = at ? { at } : { minutes };
  return answerSwitch(c, await getMaintenance(c.env).changeEnd(readWindow(body), end, actorOf(c), body.isBadTimeAccepted === true), "change_end", end);
});

maintenance.post("/ending", async (c) => {
  const body = await readBody(c);
  if (typeof body.opensItself !== "boolean") return c.json({ error: "Choose what happens at the end" }, 400);
  const refusal = await refuseUnproven(c, body);
  if (refusal) return refusal;
  return answerSwitch(c, await getMaintenance(c.env).chooseEnding(readWindow(body), body.opensItself, actorOf(c)), "ending", { opensItself: body.opensItself });
});

maintenance.post("/tester-code", async (c) => {
  const body = await readBody(c);
  const refusal = await refuseUnproven(c, body);
  if (refusal) return refusal;
  const tester = await makeTesterCode();
  const answer = await getMaintenance(c.env).replaceTesterCode(readWindow(body), tester.hash, actorOf(c));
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
