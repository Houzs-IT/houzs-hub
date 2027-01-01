import { getMaintenance } from "../../maintenance";
import type { Env } from "../../types";

// A switch that cannot be read silences nothing.
export async function readMaintenanceCodes(env: Env, nowMs: number): Promise<{ quiet: Set<string>; closed: Set<string> }> {
  const none = { quiet: new Set<string>(), closed: new Set<string>() };
  if (!env.MAINTENANCE) return none;
  try {
    const { quiet, closed } = await getMaintenance(env).readHealthCodes(nowMs);
    return { quiet: new Set(quiet), closed: new Set(closed) };
  } catch (error) {
    console.error("[maintenance] could not be read", error);
    return none;
  }
}
