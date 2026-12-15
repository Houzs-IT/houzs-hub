// Runs one text file through filePart and builds the JSON-RPC reply, under the heap limit the parent test sets.
const [, , shape, sizeMb] = process.argv;
const { filePart } = await import("../../src/services/mcp/file-parts.ts");
const size = Math.round(Number(sizeMb) * 1024 * 1024);
const patterns = {
  prose: "Lee added a video link to Weekly sync: https://us06web.zoom.us/j/8123?pwd=Zm9vYmFy.1 Meeting ID: 812 3456 Passcode: 987654 reset at https://x.example/reset?token=Q1w2E3r4 and more.\n",
  ampRun: "a=b&",
  escRun: "a\\/",
  midRuns: `https://x/?${"%2541&a=b".repeat(900)} `,
  labelsOnly: "Password:\n",
  emlQp: "Join https://zoom.us/j/1?pwd=3DAbCd and Passcode:=20987654 caf=C3=A9 =\r\n",
  emlBase64: base64Lines(`Join https://zoom.us/j/1?pwd=AbCd Passcode: 987654 ${"x".repeat(171)}`.slice(0, 171)),
  icsFold: "DESCRIPTION:Join https://zoom.us/j/1?pwd=Ab\r\n Cd Passcode: 98\r\n 7654\r\n",
  icsFoldEvery13: "Pin: 9a?pw\r\n ",
  icsAllFoldsLf: "\n\t",
  icsAllFoldsCrlf: "\r\n ",
  emlWithheldBlocks: "Content-Transfer-Encoding: base64\r\n\r\nUGFzc2NvZGU6IDk4NzY1NA==\r\n",
  emlOneBase64Line: "QUJD",
};
const heads = {
  emlQp: "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n",
  emlBase64: "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n",
  icsFold: "BEGIN:VCALENDAR\r\n",
  icsFoldEvery13: "BEGIN:VCALENDAR\r\nDESCRIPTION:Meeting ID: 1 ",
  icsAllFoldsLf: "BEGIN:VCALENDAR\nDESCRIPTION:Passcode: 987654",
  icsAllFoldsCrlf: "BEGIN:VCALENDAR\r\nDESCRIPTION:Passcode: 987654",
  emlWithheldBlocks: "Content-Type: multipart/mixed\r\n\r\n",
  emlOneBase64Line: "Content-Type: multipart/mixed\r\n\r\nContent-Transfer-Encoding: base64\r\n\r\n",
};
const names = { emlQp: ["m.eml", "message/rfc822"], emlBase64: ["m.eml", "message/rfc822"], icsFold: ["c.ics", "text/calendar"], icsFoldEvery13: ["c.ics", "text/calendar"],
  icsAllFoldsLf: ["c.ics", "text/calendar"],
  icsAllFoldsCrlf: ["c.ics", "text/calendar"],
  emlWithheldBlocks: ["m.eml", "message/rfc822"],
  emlOneBase64Line: ["m.eml", "message/rfc822"],
};

// 171 bytes encode to 228 base64 characters: three 76-character lines, so the unit repeats as valid base64.
function base64Lines(unitText) {
  const encoded = Buffer.from(unitText, "latin1").toString("base64");
  return `${encoded.slice(0, 76)}\r\n${encoded.slice(76, 152)}\r\n${encoded.slice(152)}\r\n`;
}
const encoder = new TextEncoder();
const head = encoder.encode(heads[shape] ?? (shape.endsWith("Run") ? "https://x/?" : ""));
const unit = encoder.encode(patterns[shape]);
const bytes = new Uint8Array(size);
bytes.set(head);
for (let at = head.length; at < size; at += unit.length) bytes.set(unit.subarray(0, Math.min(unit.length, size - at)), at);
const [fileName, mimeType] = names[shape] ?? ["f.txt", "text/plain"];
if (shape === "emlBase64") bytes.fill(0x41, size - ((size - head.length) % unit.length));
const sent = await filePart({ bytes, fileName, mimeType, uriKind: "attachment", uriId: "x", part: 1, callFor: (next) => `part ${next}` });
if (!sent.ok) process.exit(3);
const reply = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(sent.meta) }, sent.item] } });
process.stdout.write(String(reply.length));
