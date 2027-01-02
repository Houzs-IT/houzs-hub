import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

// A section that is rarely needed: one line until somebody opens it.
export function Fold({ title, hint, isOpen, children }: { title: string; hint?: string; isOpen?: boolean; children: ReactNode }) {
  return (
    <details className="group/fold" open={isOpen || undefined}>
      <summary className="flex min-h-[52px] cursor-pointer list-none items-center gap-3 px-4 py-2 text-body text-ink [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span className="block text-body-lg font-semibold">{title}</span>
          {hint && <span className="block text-meta text-ink-subtle">{hint}</span>}
        </span>
        <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-subtle group-open/fold:rotate-180" />
      </summary>
      <div className="px-4 pb-4">{children}</div>
    </details>
  );
}
