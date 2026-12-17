import { test } from "node:test";
import assert from "node:assert/strict";
import { LINK_WITHHELD, scrubLinksInText, scrubReplyText, VALUE_WITHHELD } from "../src/services/mcp/link-scrub.ts";
import { scrubTextFileBytes } from "../src/services/mcp/text-file-scrub.ts";
import { BODY_WITHHELD, scrubEmlBytes } from "../src/services/mcp/eml-scrub.ts";
import { TEXT_FILE_MAX_BYTES } from "../src/services/mcp/file-parts.ts";

const encode = (text) => new TextEncoder().encode(text);
const decode = (bytes) => new TextDecoder().decode(bytes);
const fill = (head, unit, size) => head + unit.repeat(Math.ceil((size - head.length) / unit.length));
const fold = (line) => line.match(/.{1,74}/g).join("\r\n ");
const b64 = (text) => Buffer.from(text, "utf8").toString("base64");
const B64_LINE = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0";
const nestedPart = (at) => `--B\r\nContent-Type: multipart/mixed; boundary=C${at}\r\n\r\n--C${at}\r\nContent-Type: text/plain\r\n\r\nx https://zoom.us/j/1?pwd=Q\r\n`;

const ics = (bytes) => scrubTextFileBytes(bytes, "a.ics", "text/calendar");
const txt = (bytes) => scrubTextFileBytes(bytes, "a.txt", "text/plain");
const SHAPES = {
  icsInlineAttach: [(size) => fill("BEGIN:VCALENDAR\r\nATTACH;ENCODING=BASE64;VALUE=BINARY:", `${B64_LINE}\r\n `, size), ics],
  icsAllFolds: [(size) => fill("BEGIN:VCALENDAR\r\n", "x\r\n ", size), ics],
  emlTinyParts: [(size) => fill("Content-Type: multipart/mixed; boundary=B\r\n\r\n", "--B\r\nx\r\n", size), scrubEmlBytes],
  emlNestedUnclosed: [
    (size) => {
      const parts = ["Content-Type: multipart/mixed; boundary=B\r\n\r\n"];
      for (let at = 0, length = 0; length < size; at++) length += parts[parts.push(nestedPart(at)) - 1].length;
      return parts.join("");
    },
    scrubEmlBytes,
  ],
  escapedLabels: [(size) => fill("Meeting ID: 1 ", "\\nPasscode: 987654", size), txt],
  escapedLabelChain: [(size) => fill("", "\\nPasscode:", size), txt],
};

// The file is built before the clock starts: only the scrub is timed, best of two runs (other test files share the CPU).
// The quadratic versions of these shapes took from 7 s at 200 KB to over a minute.
const bestOfTwo = (scrub, bytes) => {
  let best = Infinity;
  for (let round = 0; round < 2; round++) {
    const started = performance.now();
    scrub(bytes);
    best = Math.min(best, performance.now() - started);
  }
  return best;
};

// Linear code takes about 0.4 s at the cap locally and up to 1.2 s on a busy CI runner; the quadratic versions take over a minute there.
const BUDGET_MS_BY_SIZE = [
  [200 * 1024, 1000],
  [TEXT_FILE_MAX_BYTES, 5000],
];

for (const [name, [build, scrub]] of Object.entries(SHAPES)) {
  test(`cpu: ${name} stays under 1 s at 200 KB and 5 s at the text cap`, () => {
    for (const [size, budgetMs] of BUDGET_MS_BY_SIZE) {
      const took = bestOfTwo(scrub, encode(build(size)));
      assert.ok(took < budgetMs, `${name} at ${size} bytes took ${Math.round(took)} ms (budget ${budgetMs} ms)`);
    }
  });
}

test("calendar files: Zoom's DESCRIPTION, with literal \\n escapes and folds, loses its passcode", () => {
  const description = "DESCRIPTION:Wei is inviting you to a scheduled Zoom meeting.\\n\\nJoin Zoom Meeting\\nhttps://us02web.zoom.us/j/85512345678?pwd=Abc123XyZ\\n\\nMeeting ID: 855 1234 5678\\nPasscode: 482913\\n\\n---\\n\\nOne tap mobile\\n+60312345678,,85512345678#,,,,*482913# Malaysia";
  const ics = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n${fold(description)}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const out = decode(scrubTextFileBytes(encode(ics), "invite.ics", "text/calendar"));
  assert.doesNotMatch(out, /482913\\n|Abc123XyZ/);
  assert.match(out, new RegExp(`\\\\nPasscode: ${VALUE_WITHHELD.replace(/[()]/g, "\\$&")}\\\\n`));
  assert.match(out, /Meeting ID: 855 1234 5678/);
});

test("plain-text passcodes: a label right after a literal \\n, \\r or \\t escape, also in JSON read as text", () => {
  for (const said of ["Meeting\\nPasscode: 482913", "Meeting\\r\\nPassword: Ab12cd", "Host\\tPasscode: 482913", "Meeting ID: 1\\nPIN: 4829"]) {
    assert.doesNotMatch(scrubLinksInText(said), /482913|Ab12cd|4829$/, said);
  }
  assert.equal(scrubLinksInText("Passcode:\\n482913"), `Passcode:\\n${VALUE_WITHHELD}`);
  // An escaped backslash before the n is a real backslash and a word "nPasscode", not an escape.
  assert.equal(scrubLinksInText("C:\\\\nPasscode: 482913"), "C:\\\\nPasscode: 482913");
  const reply = JSON.stringify({ notes: "Join Zoom\nMeeting ID: 855 1234 5678\nPasscode: 482913\n\tPassword: Ab12cd" });
  const cleaned = scrubReplyText(reply);
  assert.doesNotMatch(cleaned, /482913|Ab12cd/);
  assert.ok(JSON.parse(cleaned));
});

test("plain-text passcodes: the value is taken to its end before trailing punctuation is trimmed; long PINs go whole", () => {
  const long = `Password: ${"a1".repeat(31)}b.SECRETTAIL and more`;
  assert.equal(scrubLinksInText(long), `Password: ${VALUE_WITHHELD} and more`);
  assert.equal(scrubLinksInText(`Password: ${"a1".repeat(40)}.`), `Password: ${VALUE_WITHHELD}.`);
  const pin = scrubLinksInText("Meeting ID: 1 PIN: 1 2 3 4 5 6 7 8 9 10 11 12 13 14# next");
  assert.equal(pin, `Meeting ID: 1 PIN: ${VALUE_WITHHELD} next`);
});

test("e-mail files: broken structure fails closed for base64 bodies", () => {
  const secret = "Passcode: 482913 https://zoom.us/j/1?pwd=Abc123XyZ";
  const lines = (text) => b64(text.repeat(4)).match(/.{1,76}/g).join("\r\n");
  const cases = {
    noBoundary: `Content-Type: multipart/mixed\r\n\r\n--B\r\nContent-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\n${lines(secret)}\r\n--B--\r\n`,
    wrongBoundary: `Content-Type: multipart/mixed; boundary=Z\r\n\r\n--B\r\nContent-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\n${lines(secret)}\r\n--B--\r\n`,
    noBlankLine: `Content-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n${lines(secret)}\r\n`,
    encodedMessage: `Content-Type: multipart/mixed; boundary=B\r\n\r\n--B\r\nContent-Type: message/rfc822\r\nContent-Transfer-Encoding: base64\r\n\r\n${lines(`Content-Type: text/plain\r\n\r\n${secret}\r\n`)}\r\n--B--\r\n`,
    badBase64Attachment: `Content-Type: multipart/mixed; boundary=B\r\n\r\n--B\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: base64\r\n\r\n${lines(secret)}\r\n!!not base64!!\r\n--B--\r\n`,
  };
  for (const [name, eml] of Object.entries(cases)) {
    const out = decode(scrubEmlBytes(encode(eml)));
    assert.doesNotMatch(out, /482913|Abc123XyZ/, name);
    assert.ok(!out.includes(lines(secret).split("\r\n")[0]), name);
    if (name !== "encodedMessage") assert.ok(out.includes(BODY_WITHHELD), name);
  }
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 120 }, (_, at) => at)]).toString("base64");
  const image = `Content-Type: multipart/mixed; boundary=B\r\n\r\n--B\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: base64\r\n\r\n${png}\r\n--B--\r\n`;
  assert.ok(decode(scrubEmlBytes(encode(image))).includes(png), "a decodable binary attachment is sent as stored");
});

test("e-mail files: short base64 bodies in broken mail are withheld; spaced headers and trailing blanks count", () => {
  const short = b64("Passcode: 987654");
  const cases = {
    noBoundary: `Content-Type: multipart/mixed\r\n\r\n--B\r\nContent-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\n${short}\r\n--B--\r\n`,
    wrongBoundary: `Content-Type: multipart/mixed; boundary=Z\r\n\r\n--B\r\nContent-Transfer-Encoding: base64\r\n\r\n${short}\r\n--B--\r\n`,
    noBlankLine: `Content-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n${short}\r\n`,
    spacedHeader: `Content-Type: multipart/mixed\r\n\r\n--B\r\nContent-Transfer-Encoding : base64\r\n\r\n${short}\r\n`,
    trailingBlanks: `Content-Type: multipart/mixed\r\n\r\n--B\r\nContent-Transfer-Encoding: base64\r\n\r\n${short}  \t\r\n`,
  };
  for (const [name, eml] of Object.entries(cases)) {
    const out = decode(scrubEmlBytes(encode(eml)));
    assert.ok(!out.includes(short), name);
    assert.ok(out.includes(BODY_WITHHELD), name);
  }
  const parsed = `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding : base64\r\n\r\n${short}\r\n`;
  assert.match(decode(scrubEmlBytes(encode(parsed))), new RegExp(`Passcode: ${VALUE_WITHHELD.replace(/[()]/g, "\\$&")}`));
  const tiny = `Content-Type: multipart/mixed\r\n\r\n--B\r\nContent-Transfer-Encoding: base64\r\n\r\nT0s=\r\n`;
  assert.equal(decode(scrubEmlBytes(encode(tiny))), tiny);
});

test("calendar files: folded every 13 bytes, unfolded without a global replace, cleaned the same", () => {
  const ics = `BEGIN:VCALENDAR\r\nDESCRIPTION:Meeting ID: 1 Passcode: 98\r\n 7654${" x\r\n ".repeat(20000)}end\r\n`;
  const out = decode(scrubTextFileBytes(encode(ics), "a.ics", "text/calendar"));
  assert.match(out, new RegExp(`Passcode: ${VALUE_WITHHELD.replace(/[()]/g, "\\$&")}`));
  assert.ok(!out.includes("\r\n "));
  assert.ok(out.endsWith(" x x xend\r\n"));
  const untouched = encode(`BEGIN:VCALENDAR\r\nSUMMARY:Lunch${" x\r\n ".repeat(20000)}\r\n`);
  assert.equal(scrubTextFileBytes(untouched, "a.ics", "text/calendar"), untouched);
});

test("link scrub: a path with no host and a sign-in key is withheld", () => {
  assert.equal(scrubLinksInText("Open /reset/Ab12Cd34Ef56Gh78Ij90 now"), `Open ${LINK_WITHHELD} now`);
  assert.equal(scrubLinksInText("see /reset/password and /usr/local/bin"), "see /reset/password and /usr/local/bin");
});

test("e-mail files: base64 split into short lines, short values, folded headers, base64url and trailing junk are withheld", () => {
  const passcode = b64("Passcode: 987654");
  const split = (width) => passcode.match(new RegExp(`.{1,${width}}`, "g")).join("\r\n");
  const broken = (header, body) => `Content-Type: multipart/mixed\r\n\r\n--B\r\n${header}\r\n\r\n${body}\r\n--B--\r\n`;
  const cases = {
    lines15: broken("Content-Transfer-Encoding: base64", split(15)),
    lines12: broken("Content-Transfer-Encoding: base64", split(12)),
    lines8: broken("Content-Transfer-Encoding: base64", split(8)),
    lines4: broken("Content-Transfer-Encoding: base64", split(4)),
    shortValue: broken("Content-Transfer-Encoding: base64", b64("PIN 9876")),
    foldedHeader: broken("Content-Transfer-Encoding:\r\n base64", passcode),
    base64url: broken("Content-Transfer-Encoding: base64", Buffer.from("Passcode: 987654??>>").toString("base64url")),
    trailingJunk: broken("Content-Transfer-Encoding: base64", `${passcode}!`),
  };
  for (const [name, eml] of Object.entries(cases)) {
    const out = decode(scrubEmlBytes(encode(eml)));
    assert.ok(out.includes(BODY_WITHHELD), name);
    const body = eml.split("\r\n\r\n")[2].split("\r\n")[0];
    assert.ok(!out.includes(body), name);
  }
});

test("e-mail files: many withheld blocks and one 10 MB base64 line finish without running out of stack", () => {
  const block = `Content-Transfer-Encoding: base64\r\n\r\n${b64("Passcode: 987654")}\r\n`;
  const many = decode(scrubEmlBytes(encode(`Content-Type: multipart/mixed\r\n\r\n${block.repeat(20000)}`)));
  assert.equal(many.split(BODY_WITHHELD).length - 1, 20000);
  const line = decode(scrubEmlBytes(encode(`Content-Type: multipart/mixed\r\n\r\nContent-Transfer-Encoding: base64\r\n\r\n${"QUJD".repeat(2.5 * 1024 * 1024)}\r\n`)));
  assert.ok(line.includes(BODY_WITHHELD) && line.length < 1000);
});

test("calendar files: files of nothing but folds (LF and CRLF) unfold to the text around them", () => {
  for (const fold of ["\n\t", "\r\n "]) {
    const out = decode(scrubTextFileBytes(encode(`DESCRIPTION:Passcode: 98${fold.repeat(50000)}7654\r\n`), "a.ics", "text/calendar"));
    assert.equal(out, `DESCRIPTION:Passcode: ${VALUE_WITHHELD}\r\n`);
  }
});

test("link scrub: links with no scheme (host first, ./ or ../) and a sign-in key are withheld", () => {
  for (const link of ["hub.houzs.example/reset/Ab12Cd34Ef56Gh78Ij90", "./reset/Ab12Cd34Ef56Gh78Ij90", "../invite/Ab12Cd34Ef56Gh78Ij90", "hub.houzs.example:8443/reset/Ab12Cd34Ef56Gh78Ij90"]) {
    assert.equal(scrubLinksInText(`Open ${link} now`), `Open ${LINK_WITHHELD} now`, link);
  }
  assert.equal(scrubLinksInText("notes.txt and hub.houzs.example/help"), "notes.txt and hub.houzs.example/help");
});
