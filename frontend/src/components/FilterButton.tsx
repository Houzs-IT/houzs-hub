import { Check, ChevronDown } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { MENU_MOTION } from "../lib/motion-presets";

export type Option = { value: string; label: string; icon?: ReactNode };

export function useOutside<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (event: MouseEvent) => ref.current && !ref.current.contains(event.target as Node) && onClose();
    const handleKeyDown = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);
  return ref;
}

export default function FilterButton({
  label,
  options,
  selected,
  onChange,
  isDefault = false,
  searchable = false,
}: {
  label: string;
  options: Option[];
  selected: string[];
  onChange: (next: string[]) => void;
  // A preset selection the user did not choose (Status: Active) looks like an untouched filter.
  isDefault?: boolean;
  searchable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const ref = useOutside<HTMLDivElement>(open, () => setOpen(false));
  const isActive = selected.length > 0 && !isDefault;

  useEffect(() => {
    if (!open) setTerm("");
  }, [open]);

  const visibleOptions = term.trim() ? options.filter((o) => o.label.toLowerCase().includes(term.trim().toLowerCase())) : options;

  function toggle(optionValue: string) {
    onChange(selected.includes(optionValue) ? selected.filter((x) => x !== optionValue) : [...selected, optionValue]);
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`btn h-9 px-3 ${
          isActive
            ? "border border-primary/40 bg-primary-soft text-primary-ink hover:bg-primary-soft-hover"
            : "border border-line bg-surface text-ink-subtle shadow-stone hover:border-line-strong hover:text-ink"
        }`}
      >
        {label}
        {isActive && <span className="rounded-full bg-primary px-1.5 text-label font-bold leading-4 text-primary-on">{selected.length}</span>}
        <ChevronDown className="h-4 w-4" />
      </button>
      {/* Phones: the backdrop takes the dismissing tap, so it cannot also open whatever is underneath. */}
      {open && <div className="fixed inset-0 z-20 bg-black/30 sm:hidden" onClick={() => setOpen(false)} />}
      <AnimatePresence>
      {open && (
        <m.div {...MENU_MOTION} role="menu" aria-label={label} className="absolute left-0 top-10 z-30 max-h-[60vh] origin-top-left min-w-[220px] overflow-y-auto overscroll-contain rounded-[10px] border border-transparent bg-overlay py-1.5 shadow-overlay max-sm:fixed max-sm:inset-x-4 max-sm:bottom-4 max-sm:top-auto">
          {searchable && (
            <div className="px-2 pb-1.5">
              <input
                autoFocus
                className="input block w-full"
                aria-label={`Search ${label.toLowerCase()}`}
                placeholder="Search"
                value={term}
                onChange={(event) => setTerm(event.target.value)}
              />
            </div>
          )}
          {searchable && visibleOptions.length === 0 && <div className="px-3 py-1.5 text-body text-ink-subtle">No match</div>}
          {visibleOptions.map((option) => {
            const checked = selected.includes(option.value);
            return (
              <button
                key={option.value}
                role="menuitemcheckbox"
                aria-checked={checked}
                onClick={() => toggle(option.value)}
                className="tap flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-body hover:bg-primary-soft"
              >
                <span
                  className={`grid h-4 w-4 shrink-0 place-items-center rounded-[3px] border-2 ${
                    checked ? "border-primary bg-primary" : "border-line-strong"
                  }`}
                >
                  {checked && <Check className="tick h-3 w-3 text-primary-on" strokeWidth={3.5} />}
                </span>
                {option.icon}
                <span className="truncate">{option.label}</span>
              </button>
            );
          })}
          <div className={`mt-1 flex items-center border-t border-line px-3 pt-1.5 ${isActive ? "" : "sm:hidden"}`}>
            {isActive && (
              <button className="tap text-sm text-ink-subtle hover:text-primary" onClick={() => onChange([])}>
                Clear selection
              </button>
            )}
            <button className="tap ml-auto text-sm font-semibold text-primary sm:hidden" onClick={() => setOpen(false)}>
              Done
            </button>
          </div>
        </m.div>
      )}
      </AnimatePresence>
    </div>
  );
}
