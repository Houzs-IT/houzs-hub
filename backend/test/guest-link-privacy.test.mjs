// A guest manages their booking with a private link. Only the guest's own email and answer carry it: not a staff screen,
// not the history. The whole app on a throwaway Postgres, ZZTEST rows only.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
let hub;

before(async () => {
  hub = await startLiveHub();
});
after(async () => {
  await hub.stop();
  setTimeout(() => process.exit(), 200).unref();
});

async function addGuestBooking(digit) {
  const token = digit.repeat(64);
  const [meeting] = await hub.sql`INSERT INTO meetings (title, starts_at, ends_at, organizer, booked_by, created_in, guest, guest_token)
    VALUES ('ZZTEST guest visit', ${inDays(1)}, ${inDays(1.02)}, 'IT:901', 'guest', 'ZZ', ${hub.sql.json({ name: "ZZTEST Guest", people: 1 })}, ${token}) RETURNING id`;
  await hub.sql`INSERT INTO meeting_mail (meeting_id, kind, via, from_addr, to_emails, subject, html, text_body)
    VALUES (${meeting.id}, 'guest_confirm', 'ZZ', 'zz@zztest.example', ARRAY['guest@zztest.example']::text[], 'ZZTEST', ${`?b=${token}`}, ${`?b=${token}`})`;
  return { id: meeting.id, token };
}

test("no staff screen or email queue in the hub shows a guest's private link", async () => {
  const { id, token } = await addGuestBooking("a");
  const range = `from=${encodeURIComponent(inDays(0))}&to=${encodeURIComponent(inDays(3))}`;
  for (const target of [`/meetings/${id}`, `/calendar?${range}`, "/mine", "/links"]) {
    const { status, body } = await hub.byHand("admin", "GET", `/api/v1/meetings${target}`);
    assert.equal(status, 200, target);
    assert.ok(!JSON.stringify(body).includes(token), target);
  }
  const claimed = await hub.byHand("admin", "POST", "/api/v1/meetings/mail/claim", {});
  assert.deepEqual([claimed.status, claimed.body.mail], [200, []]);
});

test("the history says a guest cancelled, without the link that did it", async () => {
  for (const [digit, basePath] of [["b", "/api/v1/sys/meetings"], ["c", "/api/v1/public/meetings"]]) {
    const { token } = await addGuestBooking(digit);
    const cancelPath = basePath.includes("/sys/") ? `${basePath}/public/bookings/${token}/cancel` : `${basePath}/bookings/${token}/cancel`;
    const cancelled = await (basePath.includes("/sys/") ? hub.asReporter("POST", cancelPath, {}) : hub.byHand("admin", "POST", cancelPath, {}));
    assert.equal(cancelled.status, 200, `${basePath} ${JSON.stringify(cancelled.body)}`);
    const history = await hub.sql`SELECT entity_id FROM audit_log WHERE entity_id LIKE '%/bookings/%'`;
    assert.ok(history.length > 0, "still recorded");
    const shown = await hub.sql`SELECT count(*)::int AS n FROM audit_log WHERE audit_log::text LIKE ${`%${token}%`}`;
    assert.equal(shown[0].n, 0, basePath);
  }
});
