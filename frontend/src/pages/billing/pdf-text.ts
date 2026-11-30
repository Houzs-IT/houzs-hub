// pdf.js is loaded only when a PDF is picked, to keep it out of the main bundle.

export class PdfPasswordError extends Error {
  constructor(public wrong: boolean) {
    super(wrong ? "That password did not open the PDF." : "This PDF is locked with a password.");
  }
}

type Bit = { x: number; y: number; s: string };

export async function pdfText(file: File, password?: string): Promise<string> {
  const [pdfjs, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), password }).promise;
  } catch (error) {
    const err = error as { name?: string; code?: number };
    if (err.name === "PasswordException") throw new PdfPasswordError(err.code === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
    throw new Error("Could not read this PDF. Copy its lines and paste them instead.");
  }
  try {
    const out: string[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const bits: Bit[] = [];
      for (const textItem of (await page.getTextContent()).items) {
        if ("str" in textItem && textItem.str.trim()) bits.push({ x: textItem.transform[4] as number, y: textItem.transform[5] as number, s: textItem.str.trim() });
      }
      // Pieces printed on the same row (within 3 points up or down) become one line, left to right.
      const rows: Bit[][] = [];
      for (const bit of bits.sort((a, c) => c.y - a.y)) {
        const row = rows.find((candidate) => Math.abs(candidate[0]!.y - bit.y) <= 3);
        if (row) row.push(bit);
        else rows.push([bit]);
      }
      for (const row of rows) out.push(row.sort((a, c) => a.x - c.x).map((bit) => bit.s).join("  "));
    }
    return out.join("\n");
  } finally {
    await doc.destroy();
  }
}
