import { MALAYSIA_UTC_OFFSET_MS } from "./malaysia-time.ts";
// No dependency: an .xlsx is a zip of XML; strings are written inline so every reader opens it; deflate-raw with a stored fallback.

export type XlsxColumn = {
  key: string;
  header: string;
  kind?: "text" | "number" | "money" | "date";
  width?: number;
};

type Row = Record<string, unknown>;

// XML 1.0 forbids most control characters; a stray one makes Excel refuse the file.
// eslint-disable-next-line no-control-regex
const BAD_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

export function xmlEscape(text: string): string {
  return text.replace(BAD_XML, "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] as string);
}

export function colName(columnIndex: number): string {
  let remaining = columnIndex + 1;
  let letters = "";
  while (remaining > 0) {
    const remainder = (remaining - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    remaining = Math.floor((remaining - 1) / 26);
  }
  return letters;
}

export function myDateTime(value: unknown): string {
  const raw = value instanceof Date ? value.toISOString() : String(value ?? "");
  if (!raw) return "";
  const timestampMs = Date.parse(raw);
  if (!Number.isFinite(timestampMs) || !/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw; // a plain date stays a date
  return new Date(timestampMs + MALAYSIA_UTC_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ");
}

const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(cellText).filter(Boolean).join(", ");
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
};

function cellXml(ref: string, value: unknown, kind: XlsxColumn["kind"]): string {
  if (value === null || value === undefined || value === "") return "";
  if (kind === "number" || kind === "money") {
    const amount = typeof value === "number" ? value : Number(value);
    if (Number.isFinite(amount)) return `<c r="${ref}"${kind === "money" ? ' s="2"' : ""}><v>${kind === "money" ? Math.round(amount * 100) / 100 : amount}</v></c>`;
  }
  const text = kind === "date" ? myDateTime(value) : cellText(value);
  if (!text) return "";
  // Excel's cell limit is 32,767 characters.
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(text.slice(0, 32_000))}</t></is></c>`;
}

export function autoWidth(column: XlsxColumn, rows: Row[]): number {
  if (column.width) return column.width;
  let width = column.header.length;
  for (const row of rows.slice(0, 300)) {
    const cellValue = row[column.key];
    const length = column.kind === "money" ? cellText(cellValue).length + 4 : column.kind === "date" ? 16 : cellText(cellValue).length;
    if (length > width) width = length;
  }
  return Math.max(8, Math.min(60, width + 2));
}

export function sheetXml(columns: XlsxColumn[], rows: Row[]): string {
  const cols = columns.map((column, i) => `<col min="${i + 1}" max="${i + 1}" width="${autoWidth(column, rows)}" customWidth="1"/>`).join("");
  const head = `<row r="1">${columns.map((column, i) => `<c r="${colName(i)}1" t="inlineStr" s="1"><is><t>${xmlEscape(column.header)}</t></is></c>`).join("")}</row>`;
  const body: string[] = [];
  rows.forEach((row, rowIndex) => {
    const rowNumber = rowIndex + 2;
    body.push(`<row r="${rowNumber}">${columns.map((column, columnIndex) => cellXml(`${colName(columnIndex)}${rowNumber}`, row[column.key], column.kind)).join("")}</row>`);
  });
  const last = `${colName(Math.max(0, columns.length - 1))}${rows.length + 1}`;
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<dimension ref="A1:${last}"/>` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    `<cols>${cols}</cols>` +
    `<sheetData>${head}${body.join("")}</sheetData>` +
    `</worksheet>`
  );
}

const STYLES =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>` +
  `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
  `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="4">` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
  `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `</cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
  `</styleSheet>`;

function workbookFiles(sheetName: string, sheet: string): { name: string; data: string }[] {
  const safe = xmlEscape(sheetName.replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Sheet1");
  return [
    {
      name: "[Content_Types].xml",
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
        `</Types>`,
    },
    {
      name: "_rels/.rels",
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
        `</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<sheets><sheet name="${safe}" sheetId="1" r:id="rId1"/></sheets>` +
        `</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        `</Relationships>`,
    },
    { name: "xl/worksheets/sheet1.xml", data: sheet },
    { name: "xl/styles.xml", data: STYLES },
  ];
}

let CRC_TABLE: Uint32Array | null = null;
export function crc32(bytes: Uint8Array): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let tableIndex = 0; tableIndex < 256; tableIndex++) {
      let remainder = tableIndex;
      for (let bit = 0; bit < 8; bit++) remainder = remainder & 1 ? 0xedb88320 ^ (remainder >>> 1) : remainder >>> 1;
      CRC_TABLE[tableIndex] = remainder >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const compressionStream = new CompressionStream("deflate-raw");
    const compressed = new Response(new Blob([bytes]).stream().pipeThrough(compressionStream));
    return new Uint8Array(await compressed.arrayBuffer());
  } catch {
    return null;
  }
}

export async function zip(files: { name: string; data: Uint8Array }[], compress = true): Promise<Uint8Array> {
  const textEncoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  // 1980-01-01 00:00: a fixed stamp keeps the output reproducible.
  const dosTime = 0;
  const dosDate = (0 << 9) | (1 << 5) | 1;
  for (const file of files) {
    const name = textEncoder.encode(file.name);
    const crc = crc32(file.data);
    const packed = compress ? await deflateRaw(file.data) : null;
    const method = packed && packed.length < file.data.length ? 8 : 0;
    const body = method === 8 ? (packed as Uint8Array) : file.data;
    const localHeader = new DataView(new ArrayBuffer(30));
    localHeader.setUint32(0, 0x04034b50, true);
    localHeader.setUint16(4, 20, true);
    localHeader.setUint16(6, 0x0800, true); // UTF-8 names
    localHeader.setUint16(8, method, true);
    localHeader.setUint16(10, dosTime, true);
    localHeader.setUint16(12, dosDate, true);
    localHeader.setUint32(14, crc, true);
    localHeader.setUint32(18, body.length, true);
    localHeader.setUint32(22, file.data.length, true);
    localHeader.setUint16(26, name.length, true);
    localHeader.setUint16(28, 0, true);
    parts.push(new Uint8Array(localHeader.buffer), name, body);
    const centralHeader = new DataView(new ArrayBuffer(46));
    centralHeader.setUint32(0, 0x02014b50, true);
    centralHeader.setUint16(4, 20, true);
    centralHeader.setUint16(6, 20, true);
    centralHeader.setUint16(8, 0x0800, true);
    centralHeader.setUint16(10, method, true);
    centralHeader.setUint16(12, dosTime, true);
    centralHeader.setUint16(14, dosDate, true);
    centralHeader.setUint32(16, crc, true);
    centralHeader.setUint32(20, body.length, true);
    centralHeader.setUint32(24, file.data.length, true);
    centralHeader.setUint16(28, name.length, true);
    centralHeader.setUint32(42, offset, true);
    central.push(new Uint8Array(centralHeader.buffer), name);
    offset += 30 + name.length + body.length;
  }
  const centralSize = central.reduce((total, part) => total + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const allParts = [...parts, ...central, new Uint8Array(end.buffer)];
  const archive = new Uint8Array(allParts.reduce((total, part) => total + part.length, 0));
  let writeOffset = 0;
  for (const part of allParts) {
    archive.set(part, writeOffset);
    writeOffset += part.length;
  }
  return archive;
}

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export async function buildXlsx(sheetName: string, columns: XlsxColumn[], rows: Row[], compress = true): Promise<Uint8Array> {
  const textEncoder = new TextEncoder();
  const files = workbookFiles(sheetName, sheetXml(columns, rows)).map((file) => ({ name: file.name, data: textEncoder.encode(file.data) }));
  return zip(files, compress);
}
