import type { MaintenanceSwitch } from "../../maintenance";
import type { Env } from "../../types";

type Asker = DurableObjectStub<MaintenanceSwitch>;
type Question<Answer> = { address: string; longestMs: number; ask: (asker: Asker) => Promise<Answer>; askFromHere: () => Promise<Answer> };

// What the trip to the asker may add to the questions' own time.
const TRIP_MS = 3_000;

// The timed run can start in America, where a slow road across the ocean looks like a slow system. The staff are in Malaysia, so the questions leave from Asia too.
// Borrows the class of the maintenance switch under other names, so it never touches the switch's store: a class of its own would be one more release nobody can go back past.
// One asker per address, so no system's questions stand in line behind another's.
export async function askFromAsia<Answer>(env: Env, { address, longestMs, ask, askFromHere }: Question<Answer>): Promise<Answer> {
  if (!env.MAINTENANCE) return askFromHere();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The asker for ${address} did not answer`)), longestMs + TRIP_MS);
  });
  try {
    const asker = env.MAINTENANCE.get(env.MAINTENANCE.idFromName(`health-asker:${address}`), { locationHint: "apac" });
    return await Promise.race([ask(asker), tooLate]);
  } catch (error) {
    console.error("[health-asia]", error);
    return askFromHere();
  } finally {
    clearTimeout(timer ?? null);
  }
}
