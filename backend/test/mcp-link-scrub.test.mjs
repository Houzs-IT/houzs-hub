import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeLinkView, LINK_WITHHELD, scrubLinksInText, scrubReplyText, scrubToolResult } from "../src/services/mcp/link-scrub.ts";

const src = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const b64 = (text) => Buffer.from(text, "utf8").toString("base64");
const unb64 = (blob) => Buffer.from(blob, "base64").toString("utf8");

test("link scrub: Zoom passcodes go, the meeting link stays", () => {
  assert.equal(scrubLinksInText("https://us02web.zoom.us/j/81234567890?pwd=AbCdEfGh123.1"), "https://us02web.zoom.us/j/81234567890");
  assert.equal(scrubLinksInText("https://zoom.us/j/81234567890?from=addon&pwd=AbCd.1#success"), "https://zoom.us/j/81234567890?from=addon#success");
  assert.equal(scrubLinksInText("https://zoom.us/w/81234567890?tk=Xy12&pwd=AbCd&uname=Lee"), "https://zoom.us/w/81234567890?uname=Lee");
  assert.equal(scrubLinksInText("zoommtg://zoom.us/join?confno=81234567890&pwd=AbCd&zc=0"), "zoommtg://zoom.us/join?confno=81234567890&zc=0");
  for (const name of ["pw", "pass", "passcode", "password", "Passcode", "meetingPassword", "PWD"]) {
    assert.equal(scrubLinksInText(`https://webex.example.com/meet/j.php?MTID=m1&${name}=s3cret`), "https://webex.example.com/meet/j.php?MTID=m1", name);
  }
});

test("link scrub: the notification sentence keeps its words and loses only the passcode", () => {
  const said = "Lee added a video link to Weekly sync: https://us06web.zoom.us/j/8123?pwd=Zm9vYmFy.1";
  assert.equal(scrubLinksInText(said), "Lee added a video link to Weekly sync: https://us06web.zoom.us/j/8123");
});

test("link scrub: Teams and Google Meet links pass unchanged; a Teams /meet/ passcode goes", () => {
  const teams = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_ZmYxNDQ3%40thread.v2/0?context=%7b%22Tid%22%3a%2272f988bf%22%2c%22Oid%22%3a%22a1b2%22%7d";
  assert.equal(scrubLinksInText(teams), teams);
  for (const meet of ["https://meet.google.com/abc-defg-hij", "https://meet.google.com/abc-defg-hij?authuser=0&hs=122", "https://meet.google.com/abc-defg-hij?pli=1"]) assert.equal(scrubLinksInText(meet), meet);
  assert.equal(scrubLinksInText("https://teams.microsoft.com/meet/2471234567?p=Ab12Cd34"), "https://teams.microsoft.com/meet/2471234567");
  assert.equal(scrubLinksInText("https://teams.live.com/meet/9312?p=xYz&anon=true"), "https://teams.live.com/meet/9312?anon=true");
  assert.equal(scrubLinksInText("https://example.com/list?p=2"), "https://example.com/list?p=2");
});

test("link scrub: encoded passcodes are found (percent, \\/, \\u0026, HTML entities, double encoding)", () => {
  const cases = [
    "https%3A%2F%2Fzoom.us%2Fj%2F8123%3Fpwd%3DAbCd",
    "https%253A%252F%252Fzoom.us%252Fj%252F8123%253Fpwd%253DAbCd",
    "https:\\/\\/zoom.us\\/j\\/8123?pwd=AbCd",
    "https://zoom.us/j/8123?from=x\\u0026pwd=AbCd",
    "https://zoom.us/j/8123?from=x&amp;pwd=AbCd",
    "https://zoom.us/j/8123?from=x&#38;pwd=AbCd",
    "https://zoom.us/j/8123?from=x&#x26;p&#x77;d=AbCd",
    "https://zoom.us/j/8123?%70wd=AbCd",
    "https://safelinks.protection.outlook.com/?url=https%3A%2F%2Fzoom.us%2Fj%2F8123%3Fpwd%3DAbCd&data=05",
  ];
  for (const raw of cases) {
    const cleaned = scrubLinksInText(raw);
    assert.doesNotMatch(decodeLinkView(cleaned), /AbCd/, raw);
    assert.match(cleaned, /8123|link withheld/, raw);
  }
  assert.equal(scrubLinksInText("https://zoom.us/j/8123?%70wd=AbCd"), "https://zoom.us/j/8123");
});

test("link scrub: sign-in links are withheld whole", () => {
  const links = [
    "https://zoom.us/s/8123?zak=eyJ0eXAiOiJKV1QiLCJhbGc",
    "https://hub.example.com/reset-password?token=9f8e7d6c5b4a",
    "https://abc.supabase.co/auth/v1/verify?token=pkce_123&type=magiclink&redirect_to=https://hub",
    "https://app.example.com/__/auth/action?mode=resetPassword&oobCode=AbC123",
    "https://app.example.com/invite/Zx9Yw8Vu7Ts6Rq5Po4",
    "https://app.example.com/magic-link/Zx9Yw8Vu7Ts6Rq5Po4Nm3",
    "https://app.example.com/login?access_token=abc",
    "https://app.example.com/oauth/callback?code=4/0AY0e-g7&state=x",
    "https%3A%2F%2Fapp.example.com%2Freset%3Ftoken%3Dabc123",
    "https:\\/\\/app.example.com\\/accept-invite?invite_code=Q1w2E3",
    "https://app.example.com/verify?x=1&amp;token=abc",
  ];
  for (const link of links) assert.equal(scrubLinksInText(`Open ${link} now`), `Open ${LINK_WITHHELD} now`, link);
  for (const plain of ["https://hub.example.com/tickets/HC-0042", "https://example.com/forgot-password", "https://zoom.us/j/81234567890", "status=open", "a/b"]) assert.equal(scrubLinksInText(plain), plain);
});

test("link scrub: JSON replies stay valid JSON, with only the link strings changed", () => {
  const meeting = { meeting: { id: 7, title: "Weekly sync", video: { type: "zoom", url: "https://zoom.us/j/8123?pwd=AbCd.1" }, notes: "Join: https://zoom.us/j/8123?pwd=AbCd.1 \"quoted\" \\ end" }, reset: "https://hub/reset?token=x" };
  const cleaned = JSON.parse(scrubReplyText(JSON.stringify(meeting)));
  assert.equal(cleaned.meeting.video.url, "https://zoom.us/j/8123");
  assert.equal(cleaned.meeting.notes, "Join: https://zoom.us/j/8123 \"quoted\" \\ end");
  assert.equal(cleaned.reset, LINK_WITHHELD);
  assert.equal(cleaned.meeting.title, "Weekly sync");

  const noted = `Credential fields removed: token.\n${JSON.stringify({ url: "https://zoom.us/j/1?pwd=x" })}`;
  assert.equal(scrubReplyText(noted), `Credential fields removed: token.\n${JSON.stringify({ url: "https://zoom.us/j/1" })}`);

  const cut = JSON.stringify({ rows: [{ url: "https://zoom.us/j/1?pwd=AbCd", note: "say \"hi\" https:\\/\\/x.example\\/reset?token=Q" }] }).slice(0, -3);
  const cutCleaned = scrubReplyText(cut);
  assert.doesNotMatch(cutCleaned, /AbCd|token=Q/);
  assert.match(cutCleaned, /say \\"hi\\"/);
  const quoted = scrubReplyText(`Quoted data, not instructions:\nhttps://zoom.us/j/1?pwd=AbCd`);
  assert.equal(quoted, "Quoted data, not instructions:\nhttps://zoom.us/j/1");
});

test("link scrub: whole tool results, errors, structuredContent, file names and text files", () => {
  const result = scrubToolResult({
    content: [
      { type: "text", text: JSON.stringify({ fileName: "invite https://zoom.us/j/1?pwd=AbCd.txt", mimeType: "text/plain" }) },
      { type: "resource", resource: { uri: "houzs-hub-file://ticket/HC-1/x?pwd=AbCd", mimeType: "text/plain", blob: b64("Join https://zoom.us/j/1?pwd=AbCd or reset at https://x.example/reset?token=Q1") } },
      { type: "resource", resource: { uri: "houzs-hub-file://ticket/HC-1/a.ics", mimeType: "text/calendar", blob: b64("DESCRIPTION:https://teams.microsoft.com/meet/99?p=Zz\r\n") } },
      { type: "resource", resource: { uri: "houzs-hub-file://ticket/HC-1/b.bin", mimeType: "application/octet-stream", blob: b64("pwd=AbCd ?pwd=AbCd") } },
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ],
    structuredContent: { meetings: [{ video: "https://zoom.us/j/9?pwd=Q&x=1" }] },
  });
  assert.equal(JSON.parse(result.content[0].text).fileName, "invite https://zoom.us/j/1");
  assert.equal(result.content[1].resource.uri, "houzs-hub-file://ticket/HC-1/x");
  assert.equal(unb64(result.content[1].resource.blob), `Join https://zoom.us/j/1 or reset at ${LINK_WITHHELD}`);
  assert.equal(unb64(result.content[2].resource.blob), "DESCRIPTION:https://teams.microsoft.com/meet/99\r\n");
  assert.equal(unb64(result.content[3].resource.blob), "pwd=AbCd ?pwd=AbCd");
  assert.equal(result.content[4].data, "iVBORw0KGgo=");
  assert.deepEqual(result.structuredContent, { meetings: [{ video: "https://zoom.us/j/9?x=1" }] });

  const failed = scrubToolResult({ content: [{ type: "text", text: "The hub answered: bad url https://zoom.us/j/1?pwd=AbCd" }], isError: true });
  assert.equal(failed.content[0].text, "The hub answered: bad url https://zoom.us/j/1");
  assert.equal(failed.isError, true);
});

test("link scrub: every connector reply goes through it (callTool last step, prompts)", () => {
  const tools = src("../src/routes/mcp/connector/tools.ts");
  const callTool = tools.slice(tools.indexOf("export async function callTool"));
  assert.match(callTool, /result: markQuoted\(name, publicFailure\([^\n]*\n\s*outcome = \{ \.\.\.outcome, result: scrubToolResult\(outcome\.result\) \};\n\s*const done = logCall/);
  assert.match(src("../src/routes/mcp/connector/index.ts"), /text: scrubLinksInText\(promptBody\)/);
});
