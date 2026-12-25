// Every field of every action the connector may propose, left out or filled with something odd. Each one is either refused
// before the person is asked, or works after their yes: never a yes that then fails, and never a value quietly changed.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { WRITE_CATALOG } from "../../src/services/mcp/write-catalog.ts";
import { startLiveHub } from "./mcp-live-hub.mjs";
import { DRILLS } from "./mcp-drill-specs.mjs";

const PLAIN = /Something went wrong|undefined|\[object|SELECT |violates|PostgresError/;
const LEFT_OUT = Symbol("left out");
const ODD_VALUES = {
  text: (spec) => ["", "   ", "x".repeat(spec.max ?? 500), "x".repeat((spec.max ?? 500) + 1), 5],
  int: () => [0, -1, 1.5, 999_999, "3"],
  number: () => [0, -1, 0.005, 1e12, "3"],
  bool: () => [true, false, "yes"],
  date: () => ["2026-02-30", "3 Dec", ""],
  datetime: () => ["2026-02-30T10:00:00+08:00", "tomorrow 10am", "2026-12-14T10:00:00"],
  list: () => [[], [null], ["zztest"], [{ zztest: 1 }], "zztest"],
};
// Checked against the database by hand: the hub answers these with something it set itself.
const isKept = (sent, stored) => JSON.stringify(sent) === JSON.stringify(stored) || (typeof sent === "string" && sent.trim() === (stored ?? "")) || (typeof sent === "number" && Number(sent.toFixed(2)) === Number(stored)) || (typeof sent === "boolean" && Number(sent) === Number(stored));

const fillPath = (path, target) => {
  const values = typeof target === "object" ? Object.values(target ?? {}) : [target];
  return path.replace(/:\w+/g, () => encodeURIComponent(String(values.shift())));
};
const readKey = (record, field) => field.split(".").reduce((value, key) => value?.[key], record);
// Refused on purpose although the hub takes it: a day that does not exist, a value too long to show whole, a change that changes nothing.
const STRICTER = /must be a real date|too long to show here in full|already has those values/;
const isScalar = (value) => value === null || typeof value !== "object";

// The record as the hub's own screen reads it back; a create has no target, so its record is the newest one in the list.
async function readBack(hub, entry, target) {
  const read = entry.read ?? WRITE_CATALOG.find((other) => other.id === entry.id.replace(/_create$/, "_update"))?.read;
  if (!read || (entry.kind === "create" && !(read.listBy && entry.id.endsWith("_create")))) return null;
  const { body } = await hub.byHand("admin", "GET", fillPath(read.path, target));
  const found = body?.[read.key];
  if (!read.listBy) return found ?? null;
  const wanted = String(typeof target === "object" ? (target?.[read.listBy.param] ?? "") : (target ?? ""));
  return entry.kind === "create" ? [...(found ?? [])].sort((first, second) => second.id - first.id)[0] : (found?.find((row) => String(row[read.listBy.field]) === wanted) ?? null);
}

export function drillFields(modules, isWanted = () => true) {
  describe(`drills: every field of every ${modules.join(", ")} action`, () => {
  let hub;
  before(async () => {
    hub = await startLiveHub();
  });
  after(async () => {
    await hub?.stop();
  });

  for (const entry of WRITE_CATALOG.filter((action) => action.tier !== "excluded" && action.body && modules.includes(action.module) && isWanted(action)))
    for (const [key, spec] of Object.entries({ ...entry.body, zztestField: { type: "bool" } }))
      test(`${entry.id}: ${key}`, async () => {
        const drill = DRILLS[entry.id];
        for (const odd of [...(key === "zztestField" ? [] : [LEFT_OUT]), null, ...ODD_VALUES[spec.type](spec)]) {
          const what = `${key} ${odd === LEFT_OUT ? "left out" : JSON.stringify(odd).slice(0, 60)}`;
          const record = await drill.make(hub.sql);
          const { [key]: _usual, ...rest } = drill.changes(record) ?? {};
          const changes = odd === LEFT_OUT ? rest : { ...rest, [key]: odd };
          const atStart = await hub.fingerprint();
          const proposal = await hub.propose("admin", entry.id, drill.target(record), changes);
          assert.doesNotMatch(proposal.text, /Something went wrong|\[object|PostgresError/, what);
          if (!proposal.ok) {
            assert.equal(await hub.fingerprint(), atStart, what);
            // The hub's own route is the judge: a value it takes and keeps as sent must not be refused here.
            if (odd === LEFT_OUT || !isScalar(odd) || key === "zztestField" || entry.kind === "action" || STRICTER.test(proposal.text)) continue;
            const { method, path } = entry;
            const reply = await hub.byHand("admin", method, fillPath(path, drill.target(record)), changes);
            const kept = reply.status < 300 ? await readBack(hub, entry, drill.target(record)) : null;
            const keptValue = kept ? readKey(kept, spec.field ?? key) : undefined;
            assert.ok(keptValue === undefined || JSON.stringify(keptValue) !== JSON.stringify(odd), `${what}: the hub takes and keeps this, but the connector refused it: ${proposal.text}`);
            continue;
          }
          assert.notEqual(key, "zztestField");
          const { confirmationId, approval } = proposal.value;
          const yes = await hub.confirm("admin", confirmationId);
          const reply = approval === "in_app" ? await hub.approve("admin", confirmationId) : null;
          const outcome = reply ? { ok: reply.status === 200, text: JSON.stringify(reply.body) } : yes;
          assert.equal(outcome.ok, true, `${what}: the person said yes, then: ${outcome.text}`);
          assert.doesNotMatch(outcome.text, PLAIN, what);
          if (odd === LEFT_OUT || !isScalar(odd) || entry.kind === "action") continue;
          const stored = await readBack(hub, entry, drill.target(record));
          const keptValue = stored ? readKey(stored, spec.field ?? key) : undefined;
          if (keptValue !== undefined) assert.ok(isKept(odd, keptValue), `${what}: said done, but the hub kept ${JSON.stringify(keptValue)}`);
        }
      });
});
}
