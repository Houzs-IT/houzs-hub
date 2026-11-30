import { ClipboardPaste, FileUp, Pencil, Plus } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { api, json, type BillingData as Data, type ChargeRow, type StatementLine } from "../../api/client";
import { EditDialog, Field, Select } from "../../components/EditForm";
import { money } from "../../lib/format";
import { PdfPasswordError, pdfText } from "./pdf-text";
import { systemLabel } from "./BillingCharge";
import { parseStatement, today } from "./statement-parse";

export const NOT_MATCHED = "Not matched";
export const TH = "border-b-2 border-line bg-surface-dim px-3 py-2.5 text-[10px] font-bold uppercase tracking-brand text-ink-subtle first:pl-4 last:pr-4";
export const rm = (amount: number) => money(amount, "MYR");
export const monthOf = (isoDate: string) => isoDate.slice(0, 7);
export const monthName = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString("en-MY", { month: "short", year: "numeric" });

export function lookup(data: Data) {
  const byId = new Map(data.charges.filter((c) => c.registerId).map((c) => [c.registerId, c]));
  const companyOf = (l: StatementLine) => byId.get(l.registerId)?.company || NOT_MATCHED;
  const isAi = (l: StatementLine) => byId.get(l.registerId)?.serviceType.toLowerCase() === "ai";
  const companies = [...new Set(data.charges.map((c) => c.company).filter(Boolean))].sort();
  return { byId, companyOf, isAi, companies };
}

export const sum = (lines: StatementLine[]) => lines.reduce((a, l) => a + l.amountMyr, 0);
export const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 1000) / 10}%` : "-");

// A charge is picked only when the vendor name points at exactly one sheet ID (after narrowing to the card).
function guessCharge(charges: ChargeRow[], description: string, card: string): string {
  const desc = description.toLowerCase();
  let hits = charges.filter((c) => {
    const word = c.vendor.toLowerCase().match(/[a-z0-9]+/)?.[0] ?? "";
    return word.length >= 4 && desc.includes(word);
  });
  if (card && hits.some((c) => c.card === card)) hits = hits.filter((c) => c.card === card);
  const ids = [...new Set(hits.map((c) => c.registerId).filter(Boolean))];
  return ids.length === 1 ? ids[0]! : "";
}

function vendorHit(charges: ChargeRow[], description: string) {
  const desc = description.toLowerCase();
  return charges.some((c) => {
    const word = c.vendor.toLowerCase().match(/[a-z0-9]+/)?.[0] ?? "";
    return word.length >= 4 && desc.includes(word);
  });
}

const sameLine = (a: { txnDate: string; amountMyr: number; description: string }, b: StatementLine, card: string) =>
  a.txnDate === b.txnDate && a.amountMyr === b.amountMyr && a.description.toLowerCase() === b.description.toLowerCase() && b.card === card;

type LineDraft = { txnDate: string; card: string; description: string; registerId: string; amountMyr: string; notes: string; checkedByHand: boolean };

export function Statements({ data, setData, canEdit }: { data: Data; setData: (d: Data) => void; canEdit: boolean }) {
  const { byId } = lookup(data);
  const months = useMemo(() => [...new Set(data.lines.map((l) => monthOf(l.txnDate)))].sort().reverse(), [data.lines]);
  const [month, setMonth] = useState(months[0] ?? "");
  const [card, setCard] = useState("");
  const [unmatched, setUnmatched] = useState(false);
  const [noInvoice, setNoInvoice] = useState(false);
  const invoiceOf = useMemo(() => new Map(data.invoices.filter((i) => i.statementLineId !== null).map((i) => [i.statementLineId!, i])), [data.invoices]);
  const [editing, setEditing] = useState<StatementLine | "new" | null>(null);
  const [draft, setDraft] = useState<LineDraft>({ txnDate: today(), card: "", description: "", registerId: "", amountMyr: "", notes: "", checkedByHand: false });
  const dialog = useRef<HTMLDialogElement>(null);
  const pasteDialog = useRef<HTMLDialogElement>(null);
  const [pasteText, setText] = useState("");
  const [pasteCard, setPasteCard] = useState("");
  const [ticks, setTicks] = useState<Map<number, boolean>>(new Map());
  const setPasteText = (text: string) => {
    setText(text);
    setTicks(new Map());
  };
  const [pdf, setPdf] = useState<{ file: File; password: string; locked: boolean; busy: boolean; error: string } | null>(null);

  const chargeOptions: [string, string][] = [
    ["", NOT_MATCHED],
    ...data.charges.filter((c) => c.registerId).map((c) => [c.registerId, `${c.registerId} ${c.vendor}${c.company ? ` (${c.company})` : ""}`] as [string, string]),
  ];
  const cardOptions: [string, string][] = [["", "Not known"], ...data.cards.map((c) => [c.nickname, c.nickname] as [string, string])];

  const shown = data.lines.filter(
    (l) => (!month || monthOf(l.txnDate) === month) && (!card || l.card === card) && (!unmatched || !byId.has(l.registerId)) && (!noInvoice || (!invoiceOf.has(l.id) && !l.checkedByHand)),
  );

  const open = (l: StatementLine | "new") => {
    setEditing(l);
    setDraft(
      l === "new"
        ? { txnDate: today(), card: "", description: "", registerId: "", amountMyr: "", notes: "", checkedByHand: false }
        : { ...l, amountMyr: String(l.amountMyr), checkedByHand: !!l.checkedByHand },
    );
    dialog.current?.showModal();
  };
  const save = async () => {
    const body = { ...draft, amountMyr: draft.amountMyr === "" ? null : Number(draft.amountMyr) };
    if (editing === "new") {
      const { line } = await api<{ line: StatementLine }>("/billing/lines", json("POST", body));
      setData({ ...data, lines: [line, ...data.lines] });
    } else if (editing) {
      const { line } = await api<{ line: StatementLine }>(`/billing/lines/${editing.id}`, json("PATCH", body));
      setData({ ...data, lines: data.lines.map((x) => (x.id === line.id ? line : x)) });
    }
  };
  const remove = async () => {
    if (!editing || editing === "new") return;
    await api(`/billing/lines/${editing.id}`, { method: "DELETE" });
    setData({ ...data, lines: data.lines.filter((x) => x.id !== editing.id) });
  };

  const parsed = parseStatement(pasteText);
  // Pasting the same statement twice would count its charges twice, so lines already saved are left out.
  const fresh = parsed.rows.filter((r) => !data.lines.some((l) => sameLine(r, l, pasteCard)));
  const repeats = parsed.rows.length - fresh.length;
  const ticked = (i: number) => ticks.get(i) ?? vendorHit(data.charges, fresh[i]!.description);
  const chosen = fresh.filter((_, i) => ticked(i));
  const tickAll = (on: boolean) => setTicks(new Map(fresh.map((_, i) => [i, on])));
  const addPasted = async () => {
    if (parsed.rows.length === 0) throw new Error("No lines found. Each line needs a date, a description and an amount.");
    if (fresh.length === 0) throw new Error("Every line here is already saved on this card.");
    if (chosen.length === 0) throw new Error("Tick the lines to add.");
    const lines = chosen.map((r) => ({ ...r, card: pasteCard, registerId: guessCharge(data.charges, r.description, pasteCard) }));
    const saved = await api<{ lines: StatementLine[] }>("/billing/lines/bulk", json("POST", { lines }));
    setData({ ...data, lines: [...saved.lines, ...data.lines] });
    setPasteText("");
    setPdf(null);
    setMonth(monthOf(saved.lines[0]!.txnDate));
  };
  const readPdf = async (file: File, password = "") => {
    setPdf({ file, password, locked: !!password, busy: true, error: "" });
    try {
      setPasteText(await pdfText(file, password || undefined));
      setPdf({ file, password: "", locked: false, busy: false, error: "" });
    } catch (e) {
      const locked = e instanceof PdfPasswordError;
      setPdf({ file, password: "", locked, busy: false, error: locked && !e.wrong ? "" : (e as Error).message });
    }
  };
  const set = (k: keyof LineDraft) => (v: string) => setDraft({ ...draft, [k]: v });

  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <select className="input" value={month} onChange={(event) => setMonth(event.target.value)} aria-label="Month">
          <option value="">All months</option>
          {months.map((m) => (
            <option key={m} value={m}>
              {monthName(m)}
            </option>
          ))}
        </select>
        <select className="input" value={card} onChange={(event) => setCard(event.target.value)} aria-label="Card">
          <option value="">Any card</option>
          {data.cards.map((c) => (
            <option key={c.id}>{c.nickname}</option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-[13px] text-ink-subtle">
          <input type="checkbox" checked={unmatched} onChange={(event) => setUnmatched(event.target.checked)} /> Not matched only
        </label>
        <label className="flex items-center gap-1.5 text-[13px] text-ink-subtle">
          <input type="checkbox" checked={noInvoice} onChange={(event) => setNoInvoice(event.target.checked)} /> No invoice only
        </label>
        <span className="text-xs text-ink-subtle">
          {shown.length} line(s) · {rm(sum(shown))}
        </span>
        {canEdit && (
          <div className="ml-auto flex gap-2">
            <button className="btn-default" onClick={() => pasteDialog.current?.showModal()}>
              <ClipboardPaste className="h-4 w-4" /> Add statement
            </button>
            <button className="btn-primary" onClick={() => open("new")}>
              <Plus className="h-4 w-4" /> Add line
            </button>
          </div>
        )}
      </div>

      {data.lines.length === 0 && (
        <div className="card mt-4 p-6 text-center text-sm text-ink-subtle">
          No statement lines yet. Copy the software and AI charges from a card statement and use Paste statement, or add them one by one.
        </div>
      )}
      {data.lines.length > 0 && shown.length === 0 && <div className="py-12 text-center text-sm text-ink-subtle">No lines match.</div>}

      {shown.length > 0 && (
        <div className="card mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr>
                {["Date", "Card", "As printed on the statement", "Matched to", "Amount", ""].map((h, i) => (
                  <th key={i} className={`${TH} ${h === "Amount" ? "text-right" : "text-left"}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((l) => {
                const c = byId.get(l.registerId);
                return (
                  <tr key={l.id} className="border-b border-line-subtle align-top last:border-0">
                    <td className="w-28 whitespace-nowrap px-3 py-2.5 pl-4 text-ink-subtle">{l.txnDate}</td>
                    <td className="w-32 px-3 py-2.5 text-ink-subtle">{l.card || "-"}</td>
                    <td className="px-3 py-2.5 text-ink">{l.description}</td>
                    <td className="w-56 px-3 py-2.5">
                      {c ? (
                        <>
                          <div className="text-ink">
                            {c.registerId} {c.vendor}
                          </div>
                          <div className="text-xs text-ink-subtle">{systemLabel(data, c)}</div>
                        </>
                      ) : (
                        <span className="pill bg-loz-orange text-loz-orange-ink">{NOT_MATCHED}</span>
                      )}
                      <div className="mt-1 text-xs">
                        {invoiceOf.has(l.id) ? (
                          <span className="text-loz-green-ink">✓ Invoice {invoiceOf.get(l.id)!.invoiceNo}</span>
                        ) : l.checkedByHand ? (
                          <span className="text-loz-green-ink">✓ Checked by hand</span>
                        ) : (
                          <span className="pill bg-loz-blue text-loz-blue-ink">No invoice</span>
                        )}
                      </div>
                    </td>
                    <td className="w-32 whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-ink">{rm(l.amountMyr)}</td>
                    <td className="w-12 px-3 py-2.5 pr-4 text-right">
                      {canEdit && (
                        <button className="btn-subtle h-8 w-8 px-0" title="Edit" aria-label={`Edit ${l.txnDate} ${l.description}`} onClick={() => open(l)}>
                          <Pencil className="h-4 w-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <EditDialog
        dialogRef={dialog}
        title={editing === "new" ? "Add statement line" : "Edit statement line"}
        isNew={editing === "new"}
        stamp={editing && editing !== "new" ? editing : null}
        onSave={save}
        onRemove={remove}
        onClose={() => setEditing(null)}
      >
        {editing && (
          <>
            <Field label="Date on statement" value={draft.txnDate} onChange={set("txnDate")} type="date" required />
            <Select label="Card" value={draft.card} onChange={set("card")} options={cardOptions} />
            <Field
              label="As printed on the statement"
              value={draft.description}
              onChange={(v) => setDraft({ ...draft, description: v, registerId: draft.registerId || guessCharge(data.charges, v, draft.card) })}
              hint="For example: CLOUDFLARE SAN FRANCISCO"
            />
            <Field label="Amount charged (RM)" value={draft.amountMyr} onChange={set("amountMyr")} type="number" required hint="A refund is a minus amount" />
            <Select label="Matched to" value={draft.registerId} onChange={set("registerId")} options={chargeOptions} />
            <Field label="Notes" value={draft.notes} onChange={set("notes")} />
            <Select
              label="Checked by hand"
              value={draft.checkedByHand ? "1" : "0"}
              onChange={(v) => setDraft({ ...draft, checkedByHand: v === "1" })}
              options={[["0", "No, waiting for its invoice"], ["1", "Yes, no invoice to be had (say why in Notes)"]]}
            />
          </>
        )}
      </EditDialog>

      <EditDialog
        dialogRef={pasteDialog}
        title="Add statement"
        isNew
        stamp={null}
        onSave={addPasted}
        onRemove={async () => {}}
        onClose={() => setPdf(null)}
        saveLabel={`Add ${chosen.length} line(s)`}
      >
        <div className="sm:col-span-2 text-[13px] text-ink-subtle">
          Upload the bank statement PDF, or copy its lines (or a CSV) into the box: <b>date</b>, <b>description</b>, <b>amount</b>, one per line.
          Dates like 03/09/2026 are read day first; a date without a year (24 SEP) gets the latest year that is not in the future. A foreign amount
          on the next line (USD 37.86) is kept as the line's note. Lines naming a vendor on the Register are ticked; tick any others to add. Each line
          is matched to a charge by its vendor name when that is clear; the rest stay Not matched for you to pick. Lines already saved on the card are
          left out.
        </div>
        <div className="sm:col-span-2">
          <label className="btn-default inline-flex cursor-pointer">
            <FileUp className="h-4 w-4" /> Upload PDF
            <input
              type="file"
              accept="application/pdf,.pdf"
              className="sr-only"
              onChange={(event) => {
                const pickedFile = event.target.files?.[0];
                event.target.value = "";
                if (pickedFile) void readPdf(pickedFile);
              }}
            />
          </label>
          {pdf && <span className="ml-2 text-[12px] text-ink-subtle">{pdf.busy ? `Reading ${pdf.file.name}...` : pdf.file.name}</span>}
          {pdf?.locked && !pdf.busy && (
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="block text-[12px] font-semibold text-ink-subtle">
                PDF password
                <input
                  className="input mt-1 w-56"
                  type="password"
                  autoComplete="off"
                  value={pdf.password}
                  onChange={(event) => setPdf({ ...pdf, password: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      if (pdf.password) void readPdf(pdf.file, pdf.password);
                    }
                  }}
                />
                <span className="mt-1 block text-[11px] font-normal text-ink-subtlest">
                  Often your IC number or date of birth. Used only to open the file here; never saved.
                </span>
              </label>
              <button type="button" className="btn-primary mb-5" disabled={!pdf.password} onClick={() => void readPdf(pdf.file, pdf.password)}>
                Open
              </button>
            </div>
          )}
          {pdf?.error && (
            <div role="alert" className="mt-2 rounded bg-loz-red px-3 py-2 text-[12px] text-loz-red-ink">
              {pdf.error}
            </div>
          )}
        </div>
        <label className="block text-[12px] font-semibold text-ink-subtle sm:col-span-2">
          Statement lines
          <textarea
            className="input mt-1 h-auto min-h-[160px] w-full py-2 font-mono text-[12px]"
            value={pasteText}
            onChange={(event) => setPasteText(event.target.value)}
            placeholder={"24 SEP SUPABASE SINGAPORE SG 692.36\nUSD 165.89\n03/09/2026, CLOUDFLARE SAN FRANCISCO, 25.30"}
          />
        </label>
        <Select
          label="Card these lines are on"
          value={pasteCard}
          onChange={(v) => {
            setPasteCard(v);
            setTicks(new Map());
          }}
          options={cardOptions}
        />
        <div className="self-end text-[13px] text-ink-subtle">
          {chosen.length} of {fresh.length} line(s) ticked{repeats ? `, ${repeats} already saved` : ""}
          {parsed.skipped ? `, ${parsed.skipped} skipped` : ""} · {rm(chosen.reduce((a, r) => a + r.amountMyr, 0))}
        </div>
        {fresh.length > 0 && (
          <div className="flex gap-3 text-[12px] sm:col-span-2">
            <button type="button" className="text-primary hover:underline" onClick={() => tickAll(true)}>
              Tick all
            </button>
            <button type="button" className="text-primary hover:underline" onClick={() => tickAll(false)}>
              Untick all
            </button>
            <button type="button" className="text-primary hover:underline" onClick={() => setTicks(new Map())}>
              Only Register vendors
            </button>
          </div>
        )}
        {fresh.length > 0 && (
          <ul className="max-h-56 overflow-auto text-[12px] text-ink-subtle sm:col-span-2">
            {fresh.map((r, i) => (
              <li key={i} className={`flex items-center gap-2 tabular-nums ${ticked(i) ? "text-ink" : ""}`}>
                <input
                  type="checkbox"
                  aria-label={`Add ${r.txnDate} ${r.description}`}
                  checked={ticked(i)}
                  onChange={(event) => setTicks(new Map(ticks).set(i, event.target.checked))}
                />
                <span className="w-20 shrink-0">{r.txnDate}</span>
                <span className="flex-1 truncate">{r.description}</span>
                {r.notes && <span>{r.notes}</span>}
                <span className="w-24 shrink-0 text-right">{rm(r.amountMyr)}</span>
              </li>
            ))}
          </ul>
        )}
      </EditDialog>
    </>
  );
}
