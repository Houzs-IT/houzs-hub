import { getMaintenance } from "../../maintenance";
import type { Env } from "../../types";

// Asks every system how it is, then tells the owners what needs them. The switch's own timer does this too, at the times that matter.
export async function runMaintenanceRound(env: Env): Promise<void> {
  if (!env.MAINTENANCE) return;
  const maintenance = getMaintenance(env);
  await maintenance.askAllSystems();
  if (!(await maintenance.sendDueNotices())) throw new Error("A maintenance reminder reached nobody");
}
