import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { decodeLinkView, LINK_WITHHELD, RUN_CAP, scrubExportRows, scrubLinksInText, scrubReplyText, scrubToolResult, VALUE_WITHHELD } from "../src/services/mcp/link-scrub.ts";
import { isTextFile, scrubTextFileBytes } from "../src/services/mcp/text-file-scrub.ts";
import { BODY_WITHHELD, scrubEmlBytes } from "../src/services/mcp/eml-scrub.ts";
import { filePart, PART_MAX_BYTES, TEXT_FILE_MAX_BYTES } from "../src/services/mcp/file-parts.ts";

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

test("link scrub: whole tool results, errors, structuredContent, file names and resource URIs", () => {
  const result = scrubToolResult({
    content: [
      { type: "text", text: JSON.stringify({ fileName: "invite https://zoom.us/j/1?pwd=AbCd.txt", mimeType: "text/plain" }) },
      { type: "resource", resource: { uri: "houzs-hub-file://ticket/HC-1/x?pwd=AbCd", mimeType: "text/plain", blob: b64("as sent") } },
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ],
    structuredContent: { meetings: [{ video: "https://zoom.us/j/9?pwd=Q&x=1" }] },
  });
  assert.equal(JSON.parse(result.content[0].text).fileName, "invite https://zoom.us/j/1");
  assert.equal(result.content[1].resource.uri, "houzs-hub-file://ticket/HC-1/x");
  assert.equal(unb64(result.content[1].resource.blob), "as sent");
  assert.equal(result.content[2].data, "iVBORw0KGgo=");
  assert.deepEqual(result.structuredContent, { meetings: [{ video: "https://zoom.us/j/9?x=1" }] });

  const failed = scrubToolResult({ content: [{ type: "text", text: "The hub answered: bad url https://zoom.us/j/1?pwd=AbCd" }], isError: true });
  assert.equal(failed.content[0].text, "The hub answered: bad url https://zoom.us/j/1");
  assert.equal(failed.isError, true);
});

test("plain-text passcodes: the value after the label is withheld", () => {
  const W = VALUE_WITHHELD;
  assert.equal(scrubLinksInText("Meeting ID: 123 456 789 Passcode: 987654"), `Meeting ID: 123 456 789 Passcode: ${W}`);
  assert.equal(scrubLinksInText("Join https://zoom.us/j/1\nPassword:aBc123\nHost key : 112233"), `Join https://zoom.us/j/1\nPassword:${W}\nHost key : ${W}`);
  assert.equal(scrubLinksInText("meeting password\uff1a s3cret, pass code: 42"), `meeting password\uff1a ${W}, pass code: ${W}`);
  assert.equal(scrubLinksInText("PASSCODE: 1 PIN: 4455 https://teams.microsoft.com/l/meetup-join/19%3ameeting_x"), `PASSCODE: ${W} PIN: ${W} https://teams.microsoft.com/l/meetup-join/19%3ameeting_x`);
  assert.equal(scrubLinksInText("Conference ID: 55 PIN:9#"), `Conference ID: 55 PIN:${W}`);
  assert.equal(scrubLinksInText("Printer PIN: 1234 is on the label"), "Printer PIN: 1234 is on the label", "PIN needs a meeting nearby");
  for (const plain of ["Spinning: fast", "Bypass mode: on", "Password reset done", "Passcode:", "passcodes are rotated"]) assert.equal(scrubLinksInText(plain), plain);
  const json = JSON.parse(scrubReplyText(JSON.stringify({ notes: 'Meeting ID: 1 "Passcode: 98\\7"' })));
  assert.equal(json.notes, `Meeting ID: 1 "Passcode: ${W}\\7"`);
});

test("link scrub: paging tokens stay; password / accept / set-password paths with a random key are withheld", () => {
  for (const link of ["https://api.example.com/items?page_token=Zx9Yw8Vu7", "https://api.example.com/items?nextPageToken=Zx9", "https://api.example.com/items?next_page_token=Zx9", "https://api.example.com/items?cursor=Zx9", "https://api.example.com/items?next_cursor=Zx9"]) assert.equal(scrubLinksInText(link), link);
  for (const link of ["https://app.example.com/password/Zx9Yw8Vu7Ts6Rq5Po4", "https://app.example.com/accept/Zx9Yw8Vu7Ts6Rq5Po4", "https://app.example.com/set-password/Zx9Yw8Vu7Ts6Rq5Po4", "https://app.example.com/reset?token=abc"]) assert.equal(scrubLinksInText(link), LINK_WITHHELD, link);
  for (const link of ["https://app.example.com/password", "https://app.example.com/accept/terms"]) assert.equal(scrubLinksInText(link), link);
});

test("text files: chosen by the file's own name or type, rewritten only when they decode cleanly", () => {
  for (const name of ["a.txt", "a.CSV", "a.ics", "a.json", "a.xml", "a.md", "a.html", "a.eml", "a.log"]) assert.equal(isTextFile(name, "application/octet-stream"), true, name);
  assert.equal(isTextFile("a.png", "image/png"), false);
  assert.equal(isTextFile("a.bin", "application/octet-stream"), false);
  assert.equal(isTextFile("notes", "text/plain"), true);

  const utf8 = new TextEncoder().encode("Café https://zoom.us/j/1?pwd=AbCd");
  assert.equal(new TextDecoder().decode(scrubTextFileBytes(utf8)), "Café https://zoom.us/j/1");
  const latin1 = Uint8Array.from(Buffer.from("Caf\xe9 \x93q\x94 https://zoom.us/j/1?pwd=AbCd \xff", "latin1"));
  assert.deepEqual(Buffer.from(scrubTextFileBytes(latin1)), Buffer.from("Caf\xe9 \x93q\x94 https://zoom.us/j/1 \xff", "latin1"), "Latin-1 / 1252 bytes map back unchanged");
  const utf16 = Uint8Array.from([0xff, 0xfe, ...Buffer.from("Passcode: 99 https://zoom.us/j/1?pwd=AbCd", "utf16le")]);
  const cleaned16 = scrubTextFileBytes(utf16);
  assert.deepEqual([cleaned16[0], cleaned16[1]], [0xff, 0xfe]);
  assert.equal(Buffer.from(cleaned16.subarray(2)).toString("utf16le"), `Passcode: ${VALUE_WITHHELD} https://zoom.us/j/1`);
  const bom8 = new TextEncoder().encode("\ufeffhttps://zoom.us/j/1?pwd=AbCd");
  assert.deepEqual([...scrubTextFileBytes(bom8).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
});

test("text files: cleaned whole before splitting, octet-stream .txt too; binary untouched; over the text cap refused", async () => {
  const call = (bytes, fileName, mimeType, part = 1) => filePart({ bytes, fileName, mimeType, uriKind: "attachment", uriId: "HC-1:1", part, callFor: (next) => `part ${next}` });
  const link = "https://zoom.us/j/8123?pwd=AbCdEfGh";
  assert.ok(TEXT_FILE_MAX_BYTES <= PART_MAX_BYTES, "a text file fits one part, so it is never split");
  const head = "x".repeat(TEXT_FILE_MAX_BYTES - 60) + " ";
  const atCap = await call(new TextEncoder().encode(head + link + " tail"), "export.log", "application/octet-stream");
  assert.equal(atCap.ok, true);
  assert.equal(atCap.meta.parts, 1);
  const whole = Buffer.from(atCap.item.resource.blob, "base64").toString("utf8");
  assert.doesNotMatch(whole, /AbCdEfGh/);
  assert.ok(whole.endsWith(" https://zoom.us/j/8123 tail"));

  const small = await call(new TextEncoder().encode(`Passcode: 1 ${link}`), "invite.txt", "application/octet-stream");
  assert.equal(unb64(small.item.resource.blob), `Passcode: ${VALUE_WITHHELD} https://zoom.us/j/8123`);
  const binary = Uint8Array.from([0x00, 0x01, 0x02, 0x00, ...new TextEncoder().encode(link), 0x00, 0xfe]);
  assert.deepEqual(Buffer.from((await call(binary, "dump.bin", "application/octet-stream")).item.resource.blob, "base64"), Buffer.from(binary));

  const tooBig = await call(new Uint8Array(TEXT_FILE_MAX_BYTES + 1), "huge.csv", "text/csv");
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.status, 413);
  assert.match(tooBig.message, /text file/);
});

test("text files: one multi-megabyte run of escapes or entities is scanned without a stack overflow", () => {
  for (const unit of ["a\\/", "\\u0041", "%41", "&#47;", "?a=1#"]) {
    const fileText = `https://zoom.us/${unit.repeat(Math.floor((4 * 1024 * 1024) / unit.length))}?pwd=AbCd`;
    const cleaned = new TextDecoder().decode(scrubTextFileBytes(new TextEncoder().encode(fileText)));
    assert.doesNotMatch(cleaned, /AbCd/, unit);
  }
});

test("text detection: text/*, more extensions, trimmed names, and content sniffing", async () => {
  for (const [name, mime] of [["a.tsv", ""], ["card.vcf", ""], ["c.yaml", ""], ["c.YML", ""], ["d.rtf", ""], ["e.ini", ""], ["f.conf", ""], [" notes.txt  ", ""], ["x", "text/x-anything"], ["y", " text/plain "]]) assert.equal(isTextFile(name, mime), true, name);
  const sniffed = new TextEncoder().encode("Meeting ID: 1 Passcode: 987654 https://zoom.us/j/1?pwd=AbCd");
  assert.equal(isTextFile("upload", "application/octet-stream", sniffed), true);
  assert.equal(isTextFile("photo.png", "image/png", Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x41])), false);
  assert.equal(isTextFile("doc.pdf", "application/pdf", new TextEncoder().encode("%PDF-1.7 https://zoom.us/j/1?pwd=AbCd")), false);
  assert.equal(isTextFile("blob", "application/octet-stream", Uint8Array.from([0x41, 0x00, 0x42, 0x43, 0x00, 0x00, 0x7f])), false);
  assert.equal(isTextFile("u16", "application/octet-stream", Uint8Array.from(Buffer.from("Passcode: 1234 ok", "utf16le"))), true);

  const call = (bytes, fileName, mimeType) => filePart({ bytes, fileName, mimeType, uriKind: "attachment", uriId: "HC-1:1", part: 1, callFor: (next) => `part ${next}` });
  const sent = await call(sniffed, "upload", "application/octet-stream");
  assert.equal(unb64(sent.item.resource.blob), `Meeting ID: 1 Passcode: ${VALUE_WITHHELD} https://zoom.us/j/1`);
  const bigSniffed = new Uint8Array(TEXT_FILE_MAX_BYTES + 1).fill(0x61);
  const refused = await call(bigSniffed, "upload", "application/octet-stream");
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 413);
});

test("text files: UTF-16 without a BOM is found by its NUL pattern and kept as UTF-16", () => {
  const le = Uint8Array.from(Buffer.from("Join https://zoom.us/j/1?pwd=AbCd now", "utf16le"));
  assert.equal(Buffer.from(scrubTextFileBytes(le)).toString("utf16le"), "Join https://zoom.us/j/1 now");
  const be = Uint8Array.from(Buffer.from("Join https://zoom.us/j/1?pwd=AbCd now", "utf16le").swap16());
  assert.equal(Buffer.from(scrubTextFileBytes(be)).swap16().toString("utf16le"), "Join https://zoom.us/j/1 now");
});

test("plain-text passcodes: digit groups, quotes, no colon, dash, next line, more labels; prose is left alone", () => {
  const W = VALUE_WITHHELD;
  const cases = [
    ["Meeting ID: 1 PIN: 123 456 789# then", `Meeting ID: 1 PIN: ${W} then`],
    ["Passcode: 987 654 to join", `Passcode: ${W} to join`],
    ['Password: "Abc def"', `Password: ${W}`],
    ["Passcode: 'zXy9'", `Passcode: ${W}`],
    ["Passcode 987654", `Passcode ${W}`],
    ["Passcode - 987654", `Passcode - ${W}`],
    ["Passcode:\n987654\nThanks", `Passcode:\n${W}\nThanks`],
    ["Password\n  Q8wErty\nbye", `Password\n  ${W}\nbye`],
    ["Password:\nKangaroo", `Password:\n${W}`],
    ["https://teams.microsoft.com/l/meetup-join/x Phone conference ID: 123 456 789#", `https://teams.microsoft.com/l/meetup-join/x Phone conference ID: ${W}`],
    ["Kata laluan: Rahsia88", `Kata laluan: ${W}`],
    ["\u5bc6\u7801\uff1a654321", `\u5bc6\u7801\uff1a${W}`],
    ["Host key: 112233.", `Host key: ${W}.`],
  ];
  for (const [said, expected] of cases) assert.equal(scrubLinksInText(said), expected, said);
  const prose = ["Password must be 8 characters", "Password: must change", "Password: reset.", "Your password changed yesterday", "Password\nPlease click below", "Password - required", "Passcode is on the invite", "Click the password field", "password policy updated", "Passcode: click here"];
  for (const said of prose) assert.equal(scrubLinksInText(said), said, said);
  const cutJson = '{"notes":"Passcode: ","next":"x"}';
  assert.equal(scrubLinksInText(cutJson), cutJson, "a JSON quote after the label is not taken as a value");
});

test("export_excel: cells and the sheet name go through the reply scrub before the .xlsx is built", () => {
  const rows = scrubExportRows([{ code: "HC-1", title: "Zoom https://zoom.us/j/1?pwd=AbCd", notes: "Meeting ID: 1 Passcode: 987654", amount: 1.5, price: "1.50" }]);
  assert.deepEqual(rows, [{ code: "HC-1", title: "Zoom https://zoom.us/j/1", notes: `Meeting ID: 1 Passcode: ${VALUE_WITHHELD}`, amount: 1.5, price: "1.50" }]);
  assert.match(src("../src/routes/mcp/connector/tools.ts"), /buildXlsx\(scrubReplyText\(exported\.title\), columns, scrubExportRows\(rows\)\)/);
});

test("memory: a text file at the cap, of each hostile shape, goes through filePart and the reply within a 60 MB heap", () => {
  const child = new URL("./support/scrub-memory-child.mjs", import.meta.url).pathname;
  const flags = process.execArgv.filter((flag) => flag.startsWith("--experimental") || flag.startsWith("--disable-warning"));
  for (const shape of ["prose", "ampRun", "escRun", "midRuns", "labelsOnly", "emlQp", "emlBase64", "icsFold", "icsFoldEvery13", "icsAllFoldsLf", "icsAllFoldsCrlf", "emlWithheldBlocks", "emlOneBase64Line"]) {
    const run = spawnSync(process.execPath, ["--max-old-space-size=60", ...flags, "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", child, shape, String(TEXT_FILE_MAX_BYTES / 1024 / 1024)], { encoding: "utf8" });
    assert.equal(run.status, 0, `${shape}: ${run.stderr.slice(-400)}`);
    // All-fold calendars unfold to almost nothing and a single base64 line is withheld whole: only a reply is expected there.
    const isSmallOutput = shape.startsWith("icsAllFolds") || shape === "emlOneBase64Line";
    assert.ok(Number(run.stdout) > (isSmallOutput ? 0 : 5 * 1024 * 1024), shape);
  }
});

test("reply text: a note line is only split off when JSON objects or arrays follow", () => {
  assert.equal(scrubReplyText("Meeting ID: 1\nPasscode:\n987654"), `Meeting ID: 1\nPasscode:\n${VALUE_WITHHELD}`);
  assert.equal(scrubReplyText(`Note\n${JSON.stringify({ url: "https://zoom.us/j/1?pwd=x" })}`), `Note\n${JSON.stringify({ url: "https://zoom.us/j/1" })}`);
});

test("long runs: over the cap a run is withheld only when it names a secret", () => {
  const secret = `https://x/?${"a=b&".repeat(RUN_CAP / 4)}pwd=1`;
  assert.equal(scrubLinksInText(`see ${secret} end`), `see ${LINK_WITHHELD} end`);
  const plain = `https://x/?${"a=b&".repeat(RUN_CAP / 4)}`;
  assert.equal(scrubLinksInText(`see ${plain} end`), `see ${plain} end`);
});

test("text files: windows keep a label with its value and a link whole at the window edge", () => {
  const edge = 128 * 1024;
  for (const shift of [-12, -3, 0, 5]) {
    const filler = `${"word ".repeat(Math.floor((edge + shift) / 5))}\n`;
    const fileText = `${filler}Meeting ID: 1 Passcode:\n987654 https://zoom.us/j/1?pwd=AbCd\n${"tail ".repeat(100)}`;
    const cleaned = new TextDecoder().decode(scrubTextFileBytes(new TextEncoder().encode(fileText)));
    assert.doesNotMatch(cleaned, /987654|AbCd/, String(shift));
    assert.equal(cleaned.length, fileText.length - "987654".length + VALUE_WITHHELD.length - "?pwd=AbCd".length);
  }
  const bigLatin1 = Buffer.from(`${"caf\xe9 ".repeat(60000)}https://zoom.us/j/1?pwd=AbCd \xff`, "latin1");
  assert.deepEqual(Buffer.from(scrubTextFileBytes(Uint8Array.from(bigLatin1))), Buffer.from(`${"caf\xe9 ".repeat(60000)}https://zoom.us/j/1 \xff`, "latin1"));
  const bigUtf16 = Buffer.from(`${"word ".repeat(60000)}Passcode: 4455 https://zoom.us/j/1?pwd=AbCd`, "utf16le");
  assert.equal(Buffer.from(scrubTextFileBytes(Uint8Array.from(bigUtf16))).toString("utf16le"), `${"word ".repeat(60000)}Passcode: ${VALUE_WITHHELD} https://zoom.us/j/1`);
});

test("text detection: Latin-1 .dat by printable bytes; magic bytes only stop the content check", async () => {
  const latinDat = Uint8Array.from(Buffer.from("R\xe9union https://zoom.us/j/1?pwd=AbCd \x93ok\x94", "latin1"));
  assert.equal(isTextFile("export.dat", "application/octet-stream", latinDat), true);
  const call = (bytes, fileName, mimeType) => filePart({ bytes, fileName, mimeType, uriKind: "attachment", uriId: "HC-1:1", part: 1, callFor: (next) => `part ${next}` });
  assert.deepEqual(Buffer.from((await call(latinDat, "export.dat", "application/octet-stream")).item.resource.blob, "base64"), Buffer.from("R\xe9union https://zoom.us/j/1 \x93ok\x94", "latin1"));
  assert.equal(isTextFile("a.dat", "application/octet-stream", Uint8Array.from([0x01, 0x02, 0x03, 0x41, 0x42, 0x05, 0x06, 0x07])), false);
  const gifNamedTxt = new TextEncoder().encode("GIF8 is how the memo starts https://zoom.us/j/1?pwd=AbCd");
  assert.equal(new TextDecoder().decode(scrubTextFileBytes(gifNamedTxt)), "GIF8 is how the memo starts https://zoom.us/j/1");
  const pdfAsText = new TextEncoder().encode("%PDF-1.4 https://zoom.us/j/1?pwd=AbCd");
  assert.equal(isTextFile("a.txt", "text/plain", pdfAsText), false, "%PDF is never text");
  assert.equal(scrubTextFileBytes(pdfAsText), pdfAsText);
  const pdfSent = await call(pdfAsText, "a.txt", "text/plain");
  assert.deepEqual(Buffer.from(pdfSent.item.resource.blob, "base64"), Buffer.from(pdfAsText));
  const zipNamedTxt = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode(" https://zoom.us/j/1?pwd=AbCd")]);
  assert.equal(scrubTextFileBytes(zipNamedTxt), zipNamedTxt);
});

test("plain-text passcodes: prose with small numbers stays; dashes, 'is', '=' and two-part values", () => {
  const W = VALUE_WITHHELD;
  for (const said of ["Password 2 weeks old", "Passcode 6 digits required", "Meeting ID: 1 PIN 4 digits", "Password: Expiring soon", "Passcode is on the invite", "Password is changed"]) assert.equal(scrubLinksInText(said), said, said);
  const cases = [
    ["Passcode \u2013 987654", `Passcode \u2013 ${W}`],
    ["Passcode \u2014 987654", `Passcode \u2014 ${W}`],
    ["Passcode is 987654", `Passcode is ${W}`],
    ["Pass code= 9988", `Pass code= ${W}`],
    ["Password: Ab3 cD then", `Password: ${W} then`],
    ["Password: Ab3 to join", `Password: ${W} to join`],
    ["Passcode: 987654 to join", `Passcode: ${W} to join`],
  ];
  for (const [said, expected] of cases) assert.equal(scrubLinksInText(said), expected, said);
});

test("text files: files where every break follows a label end quickly and keep each label with its value", () => {
  for (const unit of ["pin ", "Passcode: ", "is ", "Password:\n", "Passcode:\r", "x is\n"]) {
    const fileText = `Meeting ID: 1 ${unit.repeat(Math.ceil((200 * 1024) / unit.length))}987654 end`;
    const startedAt = Date.now();
    const cleaned = new TextDecoder().decode(scrubTextFileBytes(new TextEncoder().encode(fileText)));
    assert.ok(Date.now() - startedAt < 1000, `${JSON.stringify(unit)} took ${Date.now() - startedAt} ms`);
    if (!unit.includes("is")) assert.doesNotMatch(cleaned, /987654/, JSON.stringify(unit));
  }
  const labels = `${"word ".repeat(26214)}${"Passcode: 1234 ".repeat(20000)}`;
  const cleaned = new TextDecoder().decode(scrubTextFileBytes(new TextEncoder().encode(labels)));
  assert.doesNotMatch(cleaned, /1234/);
});

test("plain-text passcodes: CR-only line ends and blank lines between label and value", () => {
  const W = VALUE_WITHHELD;
  assert.equal(scrubLinksInText("Passcode:\r987654\rbye"), `Passcode:\r${W}\rbye`);
  assert.equal(scrubLinksInText("Passcode:\n\n987654"), `Passcode:\n\n${W}`);
  assert.equal(scrubLinksInText("Passcode:\r\n\r\n987654"), `Passcode:\r\n\r\n${W}`);
  assert.equal(scrubLinksInText("Password\n\nQ8wErty"), `Password\n\n${W}`);
});

test("text files: a meeting link earlier in the file makes a later PIN count", () => {
  const fileText = `Join https://zoom.us/j/1\n${"words and more words\n".repeat(20000)}PIN: 4455#\n`;
  const cleaned = new TextDecoder().decode(scrubTextFileBytes(new TextEncoder().encode(fileText)));
  assert.ok(cleaned.endsWith(`PIN: ${VALUE_WITHHELD}\n`));
  assert.equal(scrubLinksInText("PIN: 4455"), "PIN: 4455");
});

test("long runs: fail-closed for sign-in hints next to a link mark; data:image base64 is left alone", () => {
  const pad = "a=b&".repeat(RUN_CAP / 4);
  for (const run of [`https://x/accept-invite?${pad}`, `https://x/?${pad}&jwt=1`, `https://x/${"Zx9Yw8Vu7Ts6Rq5Po4"}?${pad}`]) assert.equal(scrubLinksInText(`see ${run} end`), `see ${LINK_WITHHELD} end`, run.slice(0, 40));
  const image = `data:image/png;base64,${"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg".repeat(200)}==`;
  assert.equal(scrubLinksInText(`<img src=${image}>`), `<img src=${image}>`);
  const fileImage = new TextEncoder().encode(`x ${image.replace(/==$/, "").repeat(3)} y`);
  assert.equal(scrubTextFileBytes(fileImage), fileImage);
  const notImage = `data:image/png;base64,${"QUJD".repeat(RUN_CAP)}?pwd=1`;
  assert.equal(scrubLinksInText(notImage), LINK_WITHHELD);
});

test("plain-text passcodes: label chains cost linear time", () => {
  const timed = (work) => {
    const startedAt = Date.now();
    work();
    return Date.now() - startedAt;
  };
  for (const chain of ["Passcode:".repeat(11000), "Passcode: ".repeat(11000), "Pass code:pin:".repeat(8000), `Password:${"a".repeat(200000)}`, `${"Passcode: 1 ".repeat(15000)}x`]) {
    assert.ok(timed(() => scrubLinksInText(chain)) < 500, chain.slice(0, 20));
    assert.ok(timed(() => scrubReplyText(JSON.stringify({ notes: chain }))) < 500, chain.slice(0, 20));
  }
  const chainFile = new TextEncoder().encode(`Meeting ID: 1 ${"Passcode:".repeat(Math.ceil((2 * 1024 * 1024) / 9))}`);
  assert.ok(timed(() => scrubTextFileBytes(chainFile)) < 1000);
  const longValue = `Password: Ab1${"x".repeat(100)} end`;
  assert.equal(scrubLinksInText(longValue), `Password: ${VALUE_WITHHELD} end`, "a value over 64 characters is withheld to its end");
});

test("calendar files: folded lines are read unfolded, and sent unfolded when something was cleaned", () => {
  const ics = (body) => new TextEncoder().encode(`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n${body}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`);
  const cleaned = (body, name = "invite.ics") => new TextDecoder().decode(scrubTextFileBytes(ics(body), name, "text/calendar"));
  assert.match(cleaned("DESCRIPTION:Join https://zoom.us/j/1?pwd=Ab\r\n Cd now"), /DESCRIPTION:Join https:\/\/zoom\.us\/j\/1 now/);
  assert.match(cleaned("DESCRIPTION:Join https://zoom.us/j/1?pwd=\r\n AbCd now"), /DESCRIPTION:Join https:\/\/zoom\.us\/j\/1 now/);
  assert.match(cleaned("DESCRIPTION:Join https://zoom.us/j/1?p\r\n\twd=AbCd now"), /DESCRIPTION:Join https:\/\/zoom\.us\/j\/1 now/);
  assert.match(cleaned("DESCRIPTION:Meeting ID: 1 Passc\r\n ode: 987654"), new RegExp(`Passcode: \\${VALUE_WITHHELD.slice(0, -1)}\\)`));
  const untouched = ics("SUMMARY:Weekly\r\n sync");
  assert.equal(scrubTextFileBytes(untouched, "invite.ics", "text/calendar"), untouched, "nothing to clean: sent as stored, folds kept");
  const sniffed = new TextDecoder().decode(scrubTextFileBytes(ics("DESCRIPTION:https://zoom.us/j/1?pw\r\n d=AbCd")));
  assert.doesNotMatch(sniffed, /AbCd/, "found by its BEGIN:VCALENDAR line");
  const big = `${"X-FILL:".concat("a".repeat(60), "\r\n ", "b".repeat(60), "\r\n").repeat(1500)}DESCRIPTION:https://zoom.us/j/1?pwd=Ab\r\n Cd\r\n`;
  assert.doesNotMatch(cleaned(big), /AbCd|Ab\r\n Cd/, "folds are never split across windows");
});

test("e-mail files: quoted-printable and base64 text parts are decoded, cleaned and sent as 8bit UTF-8", () => {
  const qp = "Join https://zoom.us/j/1?p=\r\nwd=3DAbCd and Passcode:=20987654 caf=C3=A9";
  const b64 = Buffer.from("Reset: https://x.example/reset?token=Q1w2E3 \u00e9t\u00e9", "utf8").toString("base64").replace(/(.{20})/g, "$1\r\n");
  const eml = [
    "From: a@example.com",
    'Content-Type: multipart/mixed; boundary="b1"',
    "",
    "--b1",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    qp,
    "--b1",
    "Content-Type: text/html;",
    ' charset="utf-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64,
    "--b1",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    "!!!not base64!!!",
    "--b1",
    "Content-Type: image/png",
    "Content-Transfer-Encoding: base64",
    "",
    "iVBORw0KGgo=",
    "--b1--",
    "",
  ].join("\r\n");
  const out = new TextDecoder().decode(scrubEmlBytes(new TextEncoder().encode(eml)));
  assert.match(out, /Join https:\/\/zoom\.us\/j\/1 and Passcode: \(withheld\) caf\u00e9/);
  assert.match(out, new RegExp(`Reset: ${LINK_WITHHELD.replace(/[()]/g, "\\$&")} \u00e9t\u00e9`));
  assert.ok(out.includes(BODY_WITHHELD));
  assert.doesNotMatch(out, /AbCd|987654|Q1w2E3|not base64/);
  assert.equal((out.match(/Content-Transfer-Encoding: 8bit/g) ?? []).length, 2);
  assert.match(out, /Content-Type: text\/html; charset=utf-8\r\n/);
  assert.ok(out.includes("Content-Type: image/png\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n--b1--"));
  const plain = new TextEncoder().encode("Subject: hi\r\n\r\nnothing here\r\n");
  assert.equal(scrubEmlBytes(plain), plain);
});

test("e-mail files go through filePart decoded; a PIN before its meeting link counts in any text file", async () => {
  const eml = "Content-Type: text/plain\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nhttps://zoom.us/j/1?pwd=3DAbCd\r\n";
  const sent = await filePart({ bytes: new TextEncoder().encode(eml), fileName: "mail.eml", mimeType: "message/rfc822", uriKind: "attachment", uriId: "HC-1:1", part: 1, callFor: (next) => `part ${next}` });
  assert.doesNotMatch(unb64(sent.item.resource.blob), /AbCd/);
  const fileText = `PIN: 4455#\n${"words and more words\n".repeat(20000)}Join https://zoom.us/j/1\n`;
  const cleaned = new TextDecoder().decode(scrubTextFileBytes(new TextEncoder().encode(fileText)));
  assert.ok(cleaned.startsWith(`PIN: ${VALUE_WITHHELD}\n`));
});

test("link scrub: every connector reply goes through it (callTool last step, prompts)", () => {
  const tools = src("../src/routes/mcp/connector/tools.ts");
  const callTool = tools.slice(tools.indexOf("export async function callTool"));
  assert.match(callTool, /result: markQuoted\(name, publicFailure\([^\n]*\n\s*outcome = \{ \.\.\.outcome, result: scrubToolResult\(outcome\.result\) \};\n\s*const done = logCall/);
  assert.match(src("../src/routes/mcp/connector/index.ts"), /text: scrubLinksInText\(promptBody\)/);
});
