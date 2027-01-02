// Open to everyone, without sign-in and without the database: the systems ask here whether they are closed.
// Nothing here can close or open a system.
import { Hono } from "hono";
import { getMaintenance } from "../../maintenance";
import type { Env } from "../../types";

const maintenanceState = new Hono<{ Bindings: Env }>();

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

export default maintenanceState;
