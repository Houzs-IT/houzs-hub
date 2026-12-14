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
};
const encoder = new TextEncoder();
const head = encoder.encode(shape.endsWith("Run") ? "https://x/?" : "");
const unit = encoder.encode(patterns[shape]);
const bytes = new Uint8Array(size);
bytes.set(head);
for (let at = head.length; at < size; at += unit.length) bytes.set(unit.subarray(0, Math.min(unit.length, size - at)), at);
const sent = await filePart({ bytes, fileName: "f.txt", mimeType: "text/plain", uriKind: "attachment", uriId: "x", part: 1, callFor: (next) => `part ${next}` });
if (!sent.ok) process.exit(3);
const reply = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(sent.meta) }, sent.item] } });
process.stdout.write(String(reply.length));
