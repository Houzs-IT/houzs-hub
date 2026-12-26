import { and, eq, lt } from "drizzle-orm";
import { schema, type DB } from "../db/client";
import { buildOtpauthUri, generateRecoveryCodes, generateSecret, hashRecoveryCode, matchStep, openSecret, sealSecret } from "./totp";

const twoStep = schema.userTwoStep;
export type TwoStepRow = typeof twoStep.$inferSelect;
export const CHALLENGE_MS = 5 * 60_000;
export const WRONG_CODE = "That code is not right, or it was already used. Wait for the next code in your app and try again.";
export const TOO_MANY_CODES = "Too many codes tried. Wait 15 minutes, or ask an IT admin to turn 2-step sign-in off for you.";

const isNotInstalled = (error: unknown): boolean => {
  const failure = error as { code?: string; cause?: { code?: string } };
  return (failure.cause?.code ?? failure.code) === "42P01";
};

// isInstalled false: the table is not there yet, so nobody can have 2-step. Any other failure is thrown, never read as off.
export async function loadTwoStep(db: DB, userId: number): Promise<{ isInstalled: boolean; row: TwoStepRow | null }> {
  try {
    const [row] = await db.select().from(twoStep).where(eq(twoStep.userId, userId)).limit(1);
    return { isInstalled: true, row: row ?? null };
  } catch (error) {
    if (isNotInstalled(error)) return { isInstalled: false, row: null };
    throw error;
  }
}

export async function findTwoStepUsers(db: DB): Promise<Set<number>> {
  try {
    const rows = await db.select({ userId: twoStep.userId, enabledAt: twoStep.enabledAt }).from(twoStep);
    return new Set(rows.filter((row) => row.enabledAt).map((row) => row.userId));
  } catch (error) {
    if (isNotInstalled(error)) return new Set();
    throw error;
  }
}

export async function removeTwoStep(db: DB, userId: number): Promise<boolean> {
  try {
    const removed = await db.delete(twoStep).where(eq(twoStep.userId, userId)).returning({ userId: twoStep.userId });
    return removed.length > 0;
  } catch (error) {
    if (isNotInstalled(error)) return false;
    throw error;
  }
}

// True when the app code is right and no code of its 30 seconds or later has been used.
export async function spendAppCode(db: DB, sealingKey: string | undefined, row: TwoStepRow, code: string): Promise<boolean> {
  const secret = await openSecret(sealingKey, row.userId, row.secret);
  if (!secret) {
    console.warn(`[two-step] the stored authenticator key of user ${row.userId} could not be opened`);
    return false;
  }
  const step = await matchStep(secret, code);
  if (step === null) return false;
  const spent = await db.update(twoStep).set({ lastStep: step }).where(and(eq(twoStep.userId, row.userId), lt(twoStep.lastStep, step))).returning({ userId: twoStep.userId });
  return spent.length > 0;
}

export async function spendRecoveryCode(db: DB, row: TwoStepRow, code: string): Promise<boolean> {
  const hashes = JSON.parse(row.recoveryCodes) as string[];
  const hash = await hashRecoveryCode(code);
  if (!hashes.includes(hash)) return false;
  const spent = await db
    .update(twoStep)
    .set({ recoveryCodes: JSON.stringify(hashes.filter((stored) => stored !== hash)) })
    .where(and(eq(twoStep.userId, row.userId), eq(twoStep.recoveryCodes, row.recoveryCodes)))
    .returning({ userId: twoStep.userId });
  return spent.length > 0;
}

export const spendAnyCode = async (db: DB, sealingKey: string | undefined, row: TwoStepRow, code: string): Promise<boolean> =>
  (await spendAppCode(db, sealingKey, row, code)) || spendRecoveryCode(db, row, code);

// A new key, not in force until a code from it is entered.
export async function startSetup(db: DB, sealingKey: string | undefined, userId: number, account: string) {
  const secret = generateSecret();
  const fresh = { secret: await sealSecret(sealingKey, userId, secret), enabledAt: null, lastStep: 0, recoveryCodes: "[]", challengeHash: null };
  await db.insert(twoStep).values({ userId, ...fresh }).onConflictDoUpdate({ target: twoStep.userId, set: fresh });
  return { secret, otpauthUri: buildOtpauthUri(secret, account, "Houzs IT Hub") };
}

export async function turnOn(db: DB, userId: number): Promise<string[]> {
  const { plain, hashes } = await generateRecoveryCodes();
  await db.update(twoStep).set({ enabledAt: new Date().toISOString(), recoveryCodes: JSON.stringify(hashes) }).where(eq(twoStep.userId, userId));
  return plain;
}
