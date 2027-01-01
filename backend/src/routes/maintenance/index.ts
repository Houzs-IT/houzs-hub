// Open to everyone, without sign-in and without the database: the systems ask here whether they are closed, and a system
// can be opened again from here when nobody can sign in. Nothing here can close a system.
import { Hono } from "hono";
import { getMaintenance } from "../../maintenance";
import { requestIp } from "../../services/rate-limit";
import { hashEmergencyCode } from "../../services/maintenance/codes";
import { findSystem } from "../../services/maintenance/systems";
import type { Env } from "../../types";

const maintenanceState = new Hono<{ Bindings: Env }>();
const LONGEST_CODE = 200;

maintenanceState.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

maintenanceState.get("/state", async (c) => {
  c.header("Access-Control-Allow-Origin", "*");
  try {
    return c.json({ v: 1, now: new Date().toISOString(), systems: await getMaintenance(c.env).readState() });
  } catch (error) {
    // Not an empty "nothing is closed": a system that gets no answer keeps the last state it knows.
    console.error("[maintenance] state", error);
    return c.json({ error: "The maintenance state could not be read" }, 503);
  }
});

maintenanceState.post("/emergency", async (c) => {
  const body = ((await c.req.json().catch(() => null)) ?? {}) as { code?: unknown; systems?: unknown };
  const typed = typeof body.code === "string" ? body.code.trim() : "";
  const codes = body.systems === "all" ? "all" : Array.isArray(body.systems) ? body.systems.filter((code): code is string => typeof code === "string" && findSystem(code) !== undefined) : [];
  if (!typed || typed.length > LONGEST_CODE) return c.json({ error: "Enter the emergency code" }, 400);
  if (codes !== "all" && !codes.length) return c.json({ error: "Choose a system to open" }, 400);
  const maintenance = getMaintenance(c.env);
  const { isRight, waitMs } = await maintenance.tryEmergencyCode(await hashEmergencyCode(typed), requestIp(c));
  if (!isRight) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    return c.json({ error: "That emergency code is not right. Check it and try again." }, 400);
  }
  const opened = await maintenance.reopenSystems(codes, { id: null, name: "Emergency code" }, true);
  return opened.ok ? c.json({ opened: opened.codes }) : c.json({ error: opened.error }, 409);
});

export default maintenanceState;
