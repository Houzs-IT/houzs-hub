// The real MaintenanceSwitch on a storage kept in memory, and systems that answer for themselves the way the contract says.
import { loadAppRoutes } from "./load-app.mjs";

function makeStorage() {
  const kept = new Map();
  const writes = [];
  let alarmAt = null;
  return {
    kept,
    writes,
    async get(key) {
      return structuredClone(kept.get(key));
    },
    async put(key, value) {
      const entries = typeof key === "string" ? { [key]: value } : key;
      writes.push(Object.keys(entries));
      for (const [name, content] of Object.entries(entries)) kept.set(name, structuredClone(content));
    },
    async list({ prefix, reverse, limit, end }) {
      const keys = [...kept.keys()].filter((key) => key.startsWith(prefix) && (!end || key < end)).sort();
      if (reverse) keys.reverse();
      return new Map(keys.slice(0, limit).map((key) => [key, structuredClone(kept.get(key))]));
    },
    setAlarm: async (atMs) => void (alarmAt = atMs),
    getAlarm: async () => alarmAt,
    deleteAlarm: async () => void (alarmAt = null),
    takeAlarm() {
      const due = alarmAt;
      alarmAt = null;
      return due;
    },
  };
}

// answers: the detail each status address gives, by address; a string is a page that is not the switch, undefined no answer.
export async function startFakeMaintenance(env = {}) {
  await loadAppRoutes();
  const { MaintenanceSwitch } = await import("../../src/index.ts");
  const storage = makeStorage();
  const answers = new Map();
  const store = new MaintenanceSwitch({ storage }, env);
  env.MAINTENANCE = { idFromName: (name) => name, get: () => store };
  const answerFor = (address) => {
    const answer = answers.get(String(address).split("?")[0]);
    if (answer === undefined) throw new Error("no answer");
    return typeof answer === "string" ? new Response(answer, { status: 404 }) : Response.json(answer);
  };
  return { env, store, storage, answers, answerFor };
}
