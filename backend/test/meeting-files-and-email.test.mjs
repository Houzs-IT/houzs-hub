// A hub user cannot set their own email (it names them in Meetings), and a meeting file can never open as a page
// on the hub's origin: its type comes from the bytes, it is always a download, and the page opens only images / PDFs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { DOWNLOAD_TYPE, detectFileType, fileDownloadHeaders } from "../src/services/meetings/meeting-files.ts";
import { viewableType } from "../../frontend/src/pages/meetings/viewable-type.ts";
import "./support/load-app.mjs";

const { default: dev, EMAIL_ADMIN_ONLY } = await import("../src/routes/portal/dev/index.ts");

function accountApp(user, writes) {
  const refuseDb = new Proxy({}, { get: (_target, method) => () => { writes.push(String(method)); throw new Error("no database in this test"); } });
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    c.set("db", refuseDb);
    await next();
  });
  app.route("/", dev);
  return app;
}

const zztestUser = { id: 66, name: "ZZTEST Finance", email: "zztest-finance@example.com", username: "zztest66", roles: ["finance"], roleName: "Finance", perms: ["billing_view"], mustChangePassword: false };
const patchMe = (app, body) => app.request("/me", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("a hub user cannot change their own email", async () => {
  const writes = [];
  const reply = await patchMe(accountApp(zztestUser, writes), { email: "md@zztest.example" });
  assert.equal(reply.status, 403);
  assert.equal((await reply.json()).error, EMAIL_ADMIN_ONLY);
  assert.deepEqual(writes, [], "nothing was read or written");
});

test("clearing the email is refused too", async () => {
  const writes = [];
  assert.equal((await patchMe(accountApp(zztestUser, writes), { email: "" })).status, 403);
  assert.deepEqual(writes, []);
});

test("the admin user edit accepts an email (Users page), behind the users permission", () => {
  const source = readFileSync(new URL("../src/routes/portal/admin/users.ts", import.meta.url), "utf8");
  const edit = source.slice(source.indexOf('users.patch("/users/:id"'));
  assert.match(edit, /body\.email !== undefined/);
  assert.match(edit, /set\.email !== undefined\) && !me\.perms\.includes\("users"\)/);
});

const bytesOf = (text) => new TextEncoder().encode(text);

test("an uploaded file's type comes from its bytes", () => {
  assert.equal(detectFileType(bytesOf("<html><script>alert(1)</script>")), DOWNLOAD_TYPE);
  assert.equal(detectFileType(bytesOf('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">')), DOWNLOAD_TYPE);
  assert.equal(detectFileType(bytesOf("%PDF-1.7")), "application/pdf");
  assert.equal(detectFileType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image/png");
  assert.equal(detectFileType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
});

test("a stored text/html or SVG file goes out as an octet-stream download with nosniff and a sandbox CSP", () => {
  for (const stored of ["text/html", "image/svg+xml", "application/xhtml+xml", ""]) {
    const headers = fileDownloadHeaders('zz"test.html', stored);
    assert.equal(headers["Content-Type"], DOWNLOAD_TYPE, stored);
    assert.match(headers["Content-Disposition"], /^attachment; filename="zztest\.html"/);
    assert.equal(headers["X-Content-Type-Options"], "nosniff");
    assert.match(headers["Content-Security-Policy"], /sandbox/);
  }
  assert.equal(fileDownloadHeaders("zztest.pdf", "application/pdf")["Content-Type"], "application/pdf");
});

test("the upload stores the detected type, not the uploader's", () => {
  const source = readFileSync(new URL("../src/routes/sys/meetings/bookings.ts", import.meta.url), "utf8");
  const upload = source.slice(source.indexOf('router.post("/meetings/:id{[0-9]+}/files"'));
  const body = upload.slice(0, upload.indexOf("\n});"));
  assert.match(body, /detectFileType\(/);
  assert.doesNotMatch(body, /file\.type/);
  const download = source.slice(source.indexOf('router.get("/meetings/:id{[0-9]+}/files/:fid{[0-9]+}"'));
  assert.match(download.slice(0, download.indexOf("\n});")), /fileDownloadHeaders\(/);
});

test("the Meetings page opens only images and PDFs in a tab; anything else is downloaded", () => {
  for (const type of ["text/html", "image/svg+xml", "application/xhtml+xml", "text/xml", "", null, undefined]) assert.equal(viewableType(type), null, String(type));
  assert.equal(viewableType("image/PNG; q=1"), "image/png");
  assert.equal(viewableType("application/pdf"), "application/pdf");
  const kit = readFileSync(new URL("../../frontend/src/pages/meetings/kit.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(kit, /new Blob\(\[blob\], \{ type: mime \}\)/, "never a blob with the uploader's type");
  const page = readFileSync(new URL("../../frontend/src/pages/meetings/index.tsx", import.meta.url), "utf8");
  assert.match(page, /openMeetingFile\(/);
});
