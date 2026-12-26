import { MoreHorizontal } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useOutside } from "../../../components/FilterButton";

// Fixed position so the table's overflow-x-auto card does not clip the menu.
export default function RowMenu({ items, disabled }: { items: { label: string; danger?: boolean; onClick: () => void }[]; disabled?: boolean }) {
  const [at, setAt] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const close = useCallback(() => setAt(null), []);
  const ref = useOutside<HTMLDivElement>(!!at, close);
  useEffect(() => {
    if (!at) return;
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [at, close]);
  return (
    <div ref={ref} className="inline-block">
      <button
        className="tap btn-subtle h-8 w-8 px-0"
        aria-label="More actions"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onClick={(event) => {
          if (at) return close();
          const buttonRect = event.currentTarget.getBoundingClientRect();
          const right = window.innerWidth - buttonRect.right;
          // On the last rows the menu opens upwards: below, it would leave the screen, and scrolling closes it.
          const isTight = window.innerHeight - buttonRect.bottom < items.length * 36 + 24;
          setAt(isTight ? { bottom: window.innerHeight - buttonRect.top + 4, right } : { top: buttonRect.bottom + 4, right });
        }}
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {at && (
        <div role="menu" style={at} className="fixed z-30 min-w-[180px] rounded-[10px] border border-transparent bg-overlay py-1.5 text-left shadow-overlay">
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              className={`tap flex w-full items-center px-3 py-1.5 text-body hover:bg-primary-soft ${it.danger ? "text-loz-red-ink" : "text-ink"}`}
              onClick={() => {
                close();
                it.onClick();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
