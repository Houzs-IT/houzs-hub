import { formatSeconds, SPLIT_PARTS, type AverageSplit } from "./slow-pages";

// Where the time of one opening went: a bar, and the same in figures.
export function TimeSplit({ split }: { split: AverageSplit | null | undefined }) {
  if (!split) return <span className="text-meta text-ink-subtlest">Not split yet</span>;
  const wholeMs = SPLIT_PARTS.reduce((sum, part) => sum + split[part.key], 0);
  return (
    <span className="block min-w-0">
      <span aria-hidden className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-line">
        {SPLIT_PARTS.filter((part) => split[part.key] > 0).map((part) => (
          <span key={part.key} className={part.fill} style={{ width: `${(split[part.key] / wholeMs) * 100}%` }} />
        ))}
      </span>
      <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-label tabular-nums text-ink-subtle">
        {SPLIT_PARTS.map((part) => (
          <span key={part.key} className="inline-flex items-center gap-1 whitespace-nowrap" title={part.meaning}>
            <span aria-hidden className={`h-2 w-2 rounded-sm ${part.fill}`} />
            {part.label} {formatSeconds(split[part.key])}
          </span>
        ))}
      </span>
    </span>
  );
}
