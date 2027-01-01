import { Hono, type Context } from "hono";
import { verifyPassword } from "../../../services/crypto";
import { returnCodeGuess, returnPasswordChangeGuess, takeCodeGuess, takePasswordChangeGuess } from "../../../services/rate-limit";
import { audit, clientIp } from "../../../services/audit";
import { TOO_MANY_CODES, WRONG_CODE, loadTwoStep, removeTwoStep, spendAnyCode, spendAppCode, startSetup, turnOn, type TwoStepRow } from "../../../services/two-step";
import type { DevApp } from "../../../types";

const myTwoStep = new Hono<DevApp>();

const NOT_SET_UP = "2-step sign-in is not ready on the hub yet. Tell the IT team.";

// Refusals are 400, not 401 or 403: the page treats 401 as "signed out".
async function readBody(c: Context<DevApp>) {
  const body = (await c.req.json().catch(() => ({}))) as { password?: unknown; code?: unknown };
  return { password: typeof body.password === "string" ? body.password : "", code: typeof body.code === "string" ? body.code.trim() : "" };
}

// The person's own password, under the same try limit as changing it. Null means it is right.
export async function refuseOwnPassword(c: Context<DevApp>, password: string, action = "two_step_failed") {
  const me = c.get("user");
  const db = c.get("db");
  const nowMs = Date.now();
  if (!(await takePasswordChangeGuess(db, me.id, nowMs))) return c.json({ error: "Too many wrong passwords. Try again in 15 minutes." }, 429);
  if (!me.passwordHash || !(await verifyPassword(password, me.passwordHash))) {
    await audit(c, { entity: "user", entityId: me.id, action, note: "Wrong password", ip: clientIp(c) });
    return c.json({ error: "Your password is not right" }, 400);
  }
  await returnPasswordChangeGuess(db, me.id, nowMs);
  return null;
}

// A code from the app or a recovery code, under the same try limit as signing in. Null means it is right.
export async function refuseOwnCode(c: Context<DevApp>, row: TwoStepRow, code: string, action = "two_step_failed") {
  const db = c.get("db");
  const nowMs = Date.now();
  if (!code) return c.json({ error: "Enter the code from your authenticator app" }, 400);
  if (!(await takeCodeGuess(db, row.userId, nowMs))) return c.json({ error: TOO_MANY_CODES }, 429);
  if (!(await spendAnyCode(db, c.env.TOTP_ENCRYPTION_KEY, row, code))) {
    await audit(c, { entity: "user", entityId: row.userId, action, note: "Wrong code", ip: clientIp(c) });
    return c.json({ error: WRONG_CODE }, 400);
  }
  await returnCodeGuess(db, row.userId, nowMs);
  return null;
}

myTwoStep.get("/", async (c) => {
  const { isInstalled, row } = await loadTwoStep(c.get("db"), c.get("user").id);
  const isEnabled = Boolean(row?.enabledAt);
  return c.json({ isAvailable: isInstalled, isEnabled, recoveryCodesLeft: row && isEnabled ? (JSON.parse(row.recoveryCodes) as string[]).length : 0 });
});

myTwoStep.post("/setup", async (c) => {
  const { password } = await readBody(c);
  if (!password) return c.json({ error: "Enter your password" }, 400);
  const me = c.get("user");
  const { isInstalled, row } = await loadTwoStep(c.get("db"), me.id);
  if (!isInstalled) return c.json({ error: NOT_SET_UP }, 503);
  if (row?.enabledAt) return c.json({ error: "2-step sign-in is already on" }, 409);
  const refusal = await refuseOwnPassword(c, password);
  if (refusal) return refusal;
  return c.json(await startSetup(c.get("db"), c.env.TOTP_ENCRYPTION_KEY, me.id, me.username ?? me.email ?? me.name));
});

myTwoStep.post("/enable", async (c) => {
  const { code } = await readBody(c);
  if (!code) return c.json({ error: "Enter the code from your authenticator app" }, 400);
  const me = c.get("user");
  const db = c.get("db");
  const { row } = await loadTwoStep(db, me.id);
  if (!row) return c.json({ error: "Start the setup again" }, 409);
  if (row.enabledAt) return c.json({ error: "2-step sign-in is already on" }, 409);
  const nowMs = Date.now();
  if (!(await takeCodeGuess(db, me.id, nowMs))) return c.json({ error: TOO_MANY_CODES }, 429);
  if (!(await spendAppCode(db, c.env.TOTP_ENCRYPTION_KEY, row, code))) return c.json({ error: WRONG_CODE }, 400);
  await returnCodeGuess(db, me.id, nowMs);
  const recoveryCodes = await turnOn(db, me.id);
  await audit(c, { entity: "user", entityId: me.id, action: "two_step_on" });
  return c.json({ recoveryCodes });
});

// Needs the password and a code, from the app or a recovery code.
myTwoStep.post("/disable", async (c) => {
  const { password, code } = await readBody(c);
  if (!password || !code) return c.json({ error: "Enter your password and a code" }, 400);
  const me = c.get("user");
  const db = c.get("db");
  const { row } = await loadTwoStep(db, me.id);
  if (!row?.enabledAt) return c.json({ error: "2-step sign-in is not on" }, 409);
  const refusal = await refuseOwnPassword(c, password);
  if (refusal) return refusal;
  const nowMs = Date.now();
  if (!(await takeCodeGuess(db, me.id, nowMs))) return c.json({ error: TOO_MANY_CODES }, 429);
  if (!(await spendAnyCode(db, c.env.TOTP_ENCRYPTION_KEY, row, code))) return c.json({ error: WRONG_CODE }, 400);
  await returnCodeGuess(db, me.id, nowMs);
  await removeTwoStep(db, me.id);
  await audit(c, { entity: "user", entityId: me.id, action: "two_step_off" });
  return c.json({ ok: true });
});

export default myTwoStep;
