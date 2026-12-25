// Who hears that a ticket changed hands. A throwaway Postgres; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub, PEOPLE } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const [bob, benLim, cara] = [PEOPLE.it[0], PEOPLE.benLim[0], PEOPLE.none[0]];
const noticesOf = async (person) => (await hub.byHand(person, "GET", "/api/v1/dev/notices")).body.notices.map((notice) => [notice.text, notice.link]).reverse();
const makeTicket = async () => (await hub.byHand("admin", "POST", "/api/v1/dev/tickets", { system_code: "ZZ", title: "ZZTEST printer", reporter_name: "ZZTEST Rita", priority: "high" })).body.code;
const give = (person, code, assigneeId) => hub.byHand(person, "PATCH", `/api/v1/dev/tickets/${code}`, { assignee_id: assigneeId });

test("the new assignee hears once who gave it, and the old one hears it moved", async () => {
  const code = await makeTicket();
  const given = [`${code} is yours now: "ZZTEST printer". High priority. Given to you by ZZTEST Alice.`, `/tickets/${code}`];
  assert.equal((await give("admin", code, bob)).status, 200);
  assert.deepEqual(await noticesOf("it"), [given]);
  await give("admin", code, bob);
  assert.equal((await noticesOf("it")).length, 1);

  const reply = new FormData();
  reply.set("body", "ZZTEST over to you");
  reply.set("assignee_id", String(benLim));
  assert.equal((await hub.byHand("admin", "POST", `/api/v1/dev/tickets/${code}/comments`, reply)).status, 201);
  assert.equal((await noticesOf("benLim"))[0][0], given[0]);
  assert.deepEqual((await noticesOf("it")).at(-1), [`${code} was given to ZZTEST Ben Lim.`, `/tickets/${code}`]);
  await give("admin", code, null);
  assert.deepEqual((await noticesOf("benLim")).at(-1), [`${code} is not yours any more. Nobody has it now.`, `/tickets/${code}`]);
  assert.deepEqual(await noticesOf("admin"), []);
});

test("picking a ticket up, giving your own away, and giving it to someone who cannot open tickets are quiet for them", async () => {
  const code = await makeTicket();
  const before = (await noticesOf("it")).length;
  await hub.byHand("it", "POST", `/api/v1/dev/tickets/${code}/pickup`, {});
  await give("it", code, cara);
  assert.equal((await noticesOf("it")).length, before);
  assert.deepEqual(await noticesOf("none"), []);
});
