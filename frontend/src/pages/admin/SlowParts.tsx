import { SystemTag } from "../../components/Bits";
import { describePage, formatSeconds, formatShare, type SlowPart } from "./slow-pages";

// When in the day staff waited, with the pages they waited on most in each part.
export function SlowParts({ parts }: { parts: SlowPart[] }) {
  if (!parts.length) return null;
  return (
    <section className="card mt-4 p-4" aria-label="When is it slow">
      <h2 className="section-title">When is it slow</h2>
      <ul className="mt-1 divide-y divide-line">
        {parts.map((part) => (
          <li key={part.key} className="flex flex-col gap-1 py-2 text-body md:flex-row md:items-baseline md:gap-4">
            <div className="md:w-56 md:shrink-0">
              <span className="block font-semibold text-ink">{part.label}</span>
              <span className="block text-label text-ink-subtlest">{part.hours}</span>
            </div>
            <span className="tabular-nums text-ink md:w-56 md:shrink-0">
              {part.opened} opened, over 3 s: {formatShare(part.slow, part.opened)}
            </span>
            <span className="min-w-0 text-meta text-ink-subtle">
              {part.pages.map((page) => (
                <span key={`${page.system} ${page.device} ${page.page}`} className="mr-3 inline-flex flex-wrap items-baseline gap-1">
                  <SystemTag code={page.system} /> {describePage(page.page)}
                  {page.device === "phone" ? " (phone)" : ""} {page.slow}x up to {formatSeconds(page.worstMs)}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
