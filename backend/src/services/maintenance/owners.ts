import type { Env } from "../../types";

// The only accounts that may switch a system, named by id in a server secret, so no role or permission can hand it out.
export function listOwnerIds(env: Pick<Env, "MAINTENANCE_OWNERS">): number[] {
  return (env.MAINTENANCE_OWNERS ?? "").split(",").map((part) => Number(part.trim())).filter((id) => Number.isInteger(id) && id > 0);
}

export const isMaintenanceOwner = (env: Pick<Env, "MAINTENANCE_OWNERS">, userId: number): boolean => listOwnerIds(env).includes(userId);

export const OWNER_PROTECTED = "This person can switch systems to maintenance, so only they can change their email, password or sign-in. Their account cannot be switched off or deleted here.";
