import { PDFDocument } from "pdf-lib";
import { isTextFile, scrubTextFileBytes } from "./text-file-scrub.ts";
import { isEmlFile, scrubEmlBytes } from "./eml-scrub.ts";

// A file tool answers with the file itself, never a link. Over 10 MB it comes in parts; over 100 MB it is refused.
export const PART_MAX_BYTES = 10 * 1024 * 1024;
export const FILE_MAX_BYTES = 100 * 1024 * 1024;
// Text files are cleaned whole before splitting, window by window. In a Worker the stored file, the cleaned copy, base64 and the reply
// all count against 128 MB, so text is capped well below the 100 MB file limit.
export const TEXT_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const FILE_URI_SCHEME = "houzs-hub-file";

export type ImageItem = { type: "image"; data: string; mimeType: string };
export type ResourceItem = { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };
export type FileItem = ImageItem | ResourceItem;

export type FileMeta = {
  fileName: string;
  mimeType: string;
  size: number;
  parts: number;
  part: number;
  partName: string;
  partSize: number;
  pages?: string;
  next?: string;
  howToJoin?: string;
};

export type FilePart = { ok: true; meta: FileMeta; item: FileItem; note: string } | { ok: false; status: number; message: string };

export type FileInput = {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  uriKind: string;
  uriId: string;
  part: number;
  callFor: (part: number) => string;
};

const EMBEDDABLE_IMAGE = /^image\/(jpeg|png|webp|gif)$/;
export const megabytes = (byteCount: number): string => (byteCount / 1024 / 1024).toFixed(1);

// Encoded in pieces of a multiple of 3 bytes, so the whole file never sits in memory twice as a binary string and base64.
export function toBase64(bytes: Uint8Array): string {
  const pieces: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x6000) pieces.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 0x6000))));
  return pieces.join("");
}

// The iPhone app cannot download a name with %, spaces or non-ASCII, so names are never percent-encoded.
export function safeFileName(name: string): string {
  return String(name ?? "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "file";
}

export const fileUri = (kind: string, id: string, name: string): string => `${FILE_URI_SCHEME}://${[kind, id, name].map(safeFileName).join("/")}`;

export function partArg(rawPart: unknown): number | null {
  if (rawPart === undefined || rawPart === null || rawPart === "") return 1;
  const part = Number(rawPart);
  return Number.isInteger(part) && part >= 1 ? part : null;
}

async function pdfOfPages(source: PDFDocument, pages: number[]): Promise<Uint8Array> {
  const pdfDocument = await PDFDocument.create();
  for (const page of await pdfDocument.copyPages(source, pages)) pdfDocument.addPage(page);
  return pdfDocument.save();
}

// A page over the limit stands alone in its group.
export async function pdfPageGroups(source: PDFDocument, maxBytes: number): Promise<number[][]> {
  const groups: number[][] = [];
  let current: number[] = [];
  let currentBytes = 0;
  for (let i = 0; i < source.getPageCount(); i += 1) {
    // eslint-disable-next-line no-await-in-loop -- one page copy in memory at a time
    const pageBytes = (await pdfOfPages(source, [i])).byteLength;
    if (current.length && currentBytes + pageBytes > maxBytes) {
      groups.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(i);
    currentBytes += pageBytes;
  }
  if (current.length) groups.push(current);
  return groups;
}

type PdfSplit = { groups: number[][]; pageCount: number; bytes: Uint8Array | null };

async function splitPdf(bytes: Uint8Array, part: number): Promise<PdfSplit | null> {
  try {
    const source = await PDFDocument.load(bytes);
    const groups = await pdfPageGroups(source, PART_MAX_BYTES);
    return { groups, pageCount: source.getPageCount(), bytes: part <= groups.length ? await pdfOfPages(source, groups[part - 1]) : null };
  } catch {
    return null;
  }
}

function itemFor(bytes: Uint8Array, mimeType: string, uri: string): FileItem {
  return EMBEDDABLE_IMAGE.test(mimeType) ? { type: "image", data: toBase64(bytes), mimeType } : { type: "resource", resource: { uri, mimeType, blob: toBase64(bytes) } };
}

const outOfRange = (part: number, parts: number, name: string): FilePart => ({
  ok: false,
  status: 400,
  message: `${name} has ${parts} part${parts === 1 ? "" : "s"}; part ${part} does not exist. Ask for part 1 to ${parts}.`,
});

export async function filePart(input: FileInput): Promise<FilePart> {
  const mimeType = input.mimeType.toLowerCase();
  const fileName = safeFileName(input.fileName);
  if (input.bytes.byteLength > FILE_MAX_BYTES) return { ok: false, status: 413, message: `${fileName} is ${megabytes(input.bytes.byteLength)} MB, over the ${megabytes(FILE_MAX_BYTES)} MB the connector can send. It is not sent.` };
  const isText = isTextFile(input.fileName, mimeType, input.bytes);
  if (isText && input.bytes.byteLength > TEXT_FILE_MAX_BYTES) {
    return { ok: false, status: 413, message: `${fileName} is a ${megabytes(input.bytes.byteLength)} MB text file, over the ${megabytes(TEXT_FILE_MAX_BYTES)} MB of text the connector can check and send. Open it in the hub instead.` };
  }
  if (isText) input = { ...input, bytes: isEmlFile(input.fileName, mimeType) ? scrubEmlBytes(input.bytes) : scrubTextFileBytes(input.bytes, input.fileName, mimeType) };
  const size = input.bytes.byteLength;
  const base = { fileName, mimeType, size };
  const uriFor = (name: string) => fileUri(input.uriKind, input.uriId, name);
  if (size <= PART_MAX_BYTES) {
    if (input.part !== 1) return outOfRange(input.part, 1, fileName);
    return { ok: true, meta: { ...base, parts: 1, part: 1, partName: fileName, partSize: size }, item: itemFor(input.bytes, mimeType, uriFor(fileName)), note: `${mimeType} ${size}B` };
  }
  const splitResult = mimeType === "application/pdf" ? await splitPdf(input.bytes, input.part) : null;
  if (splitResult && splitResult.groups.length) {
    if (!splitResult.bytes) return outOfRange(input.part, splitResult.groups.length, fileName);
    const parts = splitResult.groups.length;
    const pages = splitResult.groups[input.part - 1];
    const range = `${pages[0] + 1}-${pages[pages.length - 1] + 1}`;
    const partName = `${fileName.replace(/\.pdf$/i, "")}-pages-${range}-of-${splitResult.pageCount}.pdf`;
    return {
      ok: true,
      meta: {
        ...base,
        parts,
        part: input.part,
        partName,
        partSize: splitResult.bytes.byteLength,
        pages: range,
        next: input.part < parts ? `Part ${input.part} of ${parts}. Next: ${input.callFor(input.part + 1)}.` : `Last part (${parts} of ${parts}).`,
      },
      item: { type: "resource", resource: { uri: uriFor(partName), mimeType: "application/pdf", blob: toBase64(splitResult.bytes) } },
      note: `pdf part ${input.part}/${parts} pages ${range} ${splitResult.bytes.byteLength}B of ${size}B`,
    };
  }
  const parts = Math.ceil(size / PART_MAX_BYTES);
  if (input.part > parts) return outOfRange(input.part, parts, fileName);
  const bytes = input.bytes.subarray((input.part - 1) * PART_MAX_BYTES, Math.min(size, input.part * PART_MAX_BYTES));
  const partName = `${fileName}.part${input.part}of${parts}`;
  const partNames = Array.from({ length: parts }, (_, i) => `${fileName}.part${i + 1}of${parts}`);
  return {
    ok: true,
    meta: {
      ...base,
      parts,
      part: input.part,
      partName,
      partSize: bytes.byteLength,
      next: input.part < parts ? `Part ${input.part} of ${parts}. Next: ${input.callFor(input.part + 1)}.` : `Last part (${parts} of ${parts}).`,
      howToJoin: `Join the parts in order (Windows: copy /b ${partNames.join("+")} ${fileName}; Mac or Linux: cat ${partNames.join(" ")} > ${fileName}).`,
    },
    item: { type: "resource", resource: { uri: uriFor(partName), mimeType: "application/octet-stream", blob: toBase64(bytes) } },
    note: `byte part ${input.part}/${parts} ${bytes.byteLength}B of ${size}B`,
  };
}
