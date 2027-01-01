import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { fmtAgo, fmtDateTime } from "../../lib/format";
import { STATUS_LOOKS, sayShown, type DetailStatus } from "./health-details";

type FoldedSectionProps = {
  title: string;
  section: { status: DetailStatus; summary: string; read_at: string | null; total: number; rows: unknown[] };
  isOld: boolean;
  isOpen: boolean;
  onToggle: () => void;
  actions?: ReactNode;
  children: ReactNode;
};

export function FoldedSection({ title, section, isOld, isOpen, onToggle, actions, children }: FoldedSectionProps) {
  const looks = STATUS_LOOKS[section.status];
  return (
    <section className="card overflow-hidden" aria-label={title}>
      <button type="button" className="flex min-h-12 w-full items-start gap-3 px-4 py-3 text-left hover:bg-surface-2" aria-expanded={isOpen} onClick={onToggle}>
        <span className="min-w-0 flex-1">
          <span className="block text-body-lg font-semibold text-ink">{title}</span>
          <span className="block break-words text-meta text-ink-subtle">{section.summary}</span>
        </span>
        {!isOld && <span className={`pill mt-0.5 shrink-0 ${looks.pill}`}>{looks.label}</span>}
        <ChevronDown className={`mt-1 h-4 w-4 shrink-0 text-ink-subtle ${isOpen ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {isOpen && (
        <div className="border-t border-line">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs text-ink-subtle">
            <span title={fmtDateTime(section.read_at)}>
              {section.read_at ? `Read ${fmtAgo(section.read_at)}` : "Not read yet"}
              {section.rows.length > 0 && ` · ${sayShown(section.rows.length, section.total)}`}
            </span>
            {section.rows.length > 0 && actions}
          </div>
          {section.rows.length ? children : <p className="px-4 pb-4 text-body text-ink-subtle">Nothing to show.</p>}
        </div>
      )}
    </section>
  );
}
