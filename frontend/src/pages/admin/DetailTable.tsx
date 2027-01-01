import { Fragment, type ReactNode } from "react";

type DetailTableProps = { headings: string[]; rows: { key: string; cells: ReactNode[]; below?: ReactNode }[] };

// On a phone every row of it becomes a card, with the heading beside each fact.
export function DetailTable({ headings, rows }: DetailTableProps) {
  return (
    <div data-all-facts className="overflow-x-auto max-md:px-3 max-md:pb-3">
      <table className="w-full text-left text-body">
        <thead>
          <tr className="text-micro font-bold uppercase tracking-brand text-ink-subtlest">
            {headings.map((heading) => (
              <th key={heading} className="px-4 py-2">{heading}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Fragment key={row.key}>
              <tr className="border-t border-line align-top tabular-nums text-ink">
                {row.cells.map((cell, index) => (
                  <td key={headings[index]} className="break-words px-4 py-2">{cell}</td>
                ))}
              </tr>
              {row.below && (
                <tr className="bg-surface-2">
                  <td colSpan={headings.length} className="px-4 py-3">{row.below}</td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
