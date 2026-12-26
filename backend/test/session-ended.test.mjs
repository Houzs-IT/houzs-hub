// The sign-in page says a session ended only to a browser that had one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSignInAddress, forgetSignedIn, noteSignedIn } from "../../frontend/src/lib/signed-in.ts";

const stored = new Map();
globalThis.localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
const read = (path) => readFileSync(new URL(`../../frontend/src/${path}`, import.meta.url), "utf8");

test("never signed in, or signed out on purpose: nothing is said; a session that ended: it is said", () => {
  assert.equal(buildSignInAddress("/board"), "/login?next=%2Fboard");
  noteSignedIn();
  assert.equal(buildSignInAddress("/board"), "/login?next=%2Fboard&ended=1");
  assert.equal(buildSignInAddress("/board", "account_disabled"), "/login?next=%2Fboard&disabled=1");
  forgetSignedIn();
  assert.equal(buildSignInAddress("/board"), "/login?next=%2Fboard");
});

test("the app uses it, and the sign-in page has the sentence", () => {
  const client = read("api/client.ts");
  assert.match(client, /location\.assign\(buildSignInAddress\(/);
  assert.match(client, /noteSignedIn\(\);\n  return body as T;/);
  assert.match(client, /forgetSignedIn\(\);\n  location\.assign\("\/login"\)/);
  assert.match(read("pages/account/LoginPage.tsx"), /get\("ended"\) \? "Your session has ended\./);
});
