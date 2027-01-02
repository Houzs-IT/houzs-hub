import type { Env } from "../../types";

// Accounts named by id in a server secret: they may always switch a system, and nobody else can change or remove their account.
export function listOwnerIds(env: Pick<Env, "MAINTENANCE_OWNERS">): number[] {
  return (env.MAINTENANCE_OWNERS ?? "").split(",").map((part) => Number(part.trim())).filter((id) => Number.isInteger(id) && id > 0);
}

export const isMaintenanceOwner = (env: Pick<Env, "MAINTENANCE_OWNERS">, userId: number): boolean => listOwnerIds(env).includes(userId);

// Everybody in IT may close a system and open it again, whoever closed it, so one person away or locked out stops nobody.
export const SWITCH_PERM = "it";
export const maySwitchMaintenance = (env: Pick<Env, "MAINTENANCE_OWNERS">, user: { id: number; perms: readonly string[] }): boolean => user.perms.includes(SWITCH_PERM) || isMaintenanceOwner(env, user.id);

export const OWNER_PROTECTED = "This person can switch systems to maintenance, so only they can change their email, password or sign-in. Their account cannot be switched off or deleted here.";
