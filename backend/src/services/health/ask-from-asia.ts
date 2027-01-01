import type { MaintenanceSwitch } from "../../maintenance";
import type { Env } from "../../types";

type Asker = DurableObjectStub<MaintenanceSwitch>;

// The timed run can start in America, where a slow road across the ocean looks like a slow system. The staff are in Malaysia, so the questions leave from Asia too.
// Borrows the class of the maintenance switch under a name of its own, so it never touches the switch's store: a class of its own would be one more release nobody can go back past.
export async function askFromAsia<Answer>(env: Env, ask: (asker: Asker) => Promise<Answer>, askFromHere: () => Promise<Answer>): Promise<Answer> {
  if (!env.MAINTENANCE) return askFromHere();
  try {
    return await ask(env.MAINTENANCE.get(env.MAINTENANCE.idFromName("health-asker"), { locationHint: "apac" }));
  } catch (error) {
    console.error("[health-asia]", error);
    return askFromHere();
  }
}
