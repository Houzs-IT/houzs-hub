const FIELD_NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const NOTE_LENGTH = 160;

function readSentence(reply: string): string {
  try {
    const parsed = JSON.parse(reply) as { refused?: unknown; error?: unknown; message?: unknown } | null;
    return String(parsed?.refused ?? parsed?.error ?? parsed?.message ?? reply);
  } catch {
    return reply;
  }
}

// Kept in the lookups list, so contact details, figures and quoted words somebody typed are taken out; field names stay.
export function noteRefusal(note: string, isDone: boolean, reply: string): string {
  if (note || isDone) return note;
  return readSentence(reply)
    .replace(/"([^"]*)"/g, (whole: string, quoted: string) => (FIELD_NAME.test(quoted) ? whole : '"[value]"'))
    .replace(/[^\s@]+@[^\s@]+/g, "[email]")
    .replace(/\+?\d[\d\s-]{5,}\d/g, "[number]")
    .replace(/\d[\d,]*\.\d+|\d{1,3}(?:,\d{3})+|\d{5,}/g, "[number]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NOTE_LENGTH);
}
