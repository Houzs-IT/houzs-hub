// The account steps that decide something: what a reset mail says, who is told what, and what the Users page is given.
// The whole app on a throwaway Postgres, test records only; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const { hashPassword } = await import("../src/services/crypto.ts");

async function makePerson(username, { perms = "", email = null } = {}) {
  const [created] = await hub.sql`INSERT INTO users (name, username, email, password_hash, active, created_at, perm_allow)
    VALUES (${`ZZTEST ${username}`}, ${username}, ${email}, ${await hashPassword("zztest-Password-1")}, 1, ${new Date().toISOString()}, ${perms}) RETURNING id`;
  return created.id;
}

async function captureMail(run) {
  const mails = [];
  const harnessFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    mails.push(JSON.parse(init.body));
    return Response.json({ id: "zztest" });
  };
  hub.env.RESEND_API_KEY = "zztest-mail-key";
  try {
    await run();
  } finally {
    delete hub.env.RESEND_API_KEY;
    globalThis.fetch = harnessFetch;
  }
  return mails;
}

test("the reset mail says where to sign in, as a link", async () => {
  const id = await makePerson("zzmail", { email: "zzmail@example.test" });
  const mails = await captureMail(async () => {
    assert.equal((await hub.byHand("admin", "POST", `/api/v1/dev/admin/users/${id}/reset-password`)).status, 200);
  });
  assert.equal(mails.length, 1);
  assert.match(mails[0].text, /Sign in at: https:\/\/support\.example\/login\n/);
  assert.match(mails[0].html, /<a href="https:\/\/support\.example\/login">/);
});
