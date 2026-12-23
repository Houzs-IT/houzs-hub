import { Check, ChevronsUpDown } from "lucide-react";
import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { useOutside } from "../../../components/FilterButton";
import { ChoiceMenu, type MenuChoice } from "./ChoiceMenu";

interface FieldMenuProps<Value extends string | number | null> {
  label: string;
  value: Value;
  choices: MenuChoice<Value>[];
  disabled: boolean;
  align?: "left" | "right";
  onPick: (value: Value) => void;
  children: ReactNode;
}

export function FieldMenu<Value extends string | number | null>({ label, value, choices, disabled, align = "left", onPick, children }: FieldMenuProps<Value>): JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setIsOpen(false), []);
  const ref = useOutside<HTMLDivElement>(isOpen, close);
  const pickedLabel = choices.find((choice) => choice.value === value)?.label;

  function handlePick(picked: Value): void {
    setIsOpen(false);
    triggerRef.current?.focus();
    if (picked !== value) onPick(picked);
  }

  return (
    <div ref={ref} className="relative min-w-0">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen(!isOpen)}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={`${label}: ${pickedLabel ?? "Not set"}. Change`}
        className="tap flex min-h-[34px] w-full items-center gap-2 rounded-md px-2 text-left font-semibold text-ink hover:bg-surface-2"
      >
        {children}
        <ChevronsUpDown aria-hidden className="ml-auto h-3.5 w-3.5 shrink-0 text-ink-subtlest" />
      </button>
      {isOpen && (
        <ChoiceMenu label={label} choices={choices} value={value} className={`top-full mt-1 ${align === "left" ? "left-0" : "right-0"}`} onPick={handlePick} onClose={close} />
      )}
    </div>
  );
}

// A styled suggestion menu instead of <datalist>, whose popup the browser draws unstyled and at its own width.
export function ModuleField({ value, options, disabled, onSave }: { value: string | null; options: string[]; disabled: boolean; onSave: (v: string | null) => void }) {
  const [draft, setDraft] = useState(value ?? "");
  const [isOpen, setIsOpen] = useState(false);
  const lastSaved = useRef(value);
  const menuId = useId();
  const isTyping = draft !== (value ?? "");
  const query = draft.trim().toLowerCase();
  const suggestions = isTyping ? options.filter((option) => option.toLowerCase().includes(query)) : options;

  function save(text: string) {
    const next = text.trim() || null;
    if (next === lastSaved.current) return;
    lastSaved.current = next;
    onSave(next);
  }

  function pick(option: string) {
    setDraft(option);
    setIsOpen(false);
    save(option);
  }

  return (
    <div
      className="relative"
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        setIsOpen(false);
        save(draft);
      }}
    >
      <input
        className="inline-select mx-0 h-[34px] w-full cursor-text pl-2 pr-7 font-semibold"
        role="combobox"
        aria-label="Module"
        aria-expanded={isOpen && suggestions.length > 0}
        aria-controls={menuId}
        aria-autocomplete="list"
        placeholder="Not set"
        maxLength={60}
        value={draft}
        disabled={disabled}
        onFocus={() => setIsOpen(true)}
        onChange={(event) => {
          setDraft(event.target.value);
          setIsOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            setIsOpen(false);
            save(draft);
          }
          if (event.key === "Escape") {
            setDraft(value ?? "");
            setIsOpen(false);
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            event.currentTarget.parentElement?.querySelector<HTMLElement>("[role=option]")?.focus();
          }
        }}
      />
      <ChevronsUpDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-subtlest" />
      {isOpen && suggestions.length > 0 && (
        <div
          id={menuId}
          role="listbox"
          aria-label="Modules"
          className="absolute right-0 top-full z-30 mt-1 max-h-60 min-w-[min(220px,100%)] w-max max-w-[280px] overflow-y-auto overscroll-contain rounded-[10px] border border-line bg-overlay py-1.5 shadow-overlay"
        >
          {suggestions.map((option) => (
            <button
              key={option}
              type="button"
              role="option"
              aria-selected={option === value}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => pick(option)}
              onKeyDown={(event) => {
                const sibling = event.key === "ArrowDown" ? event.currentTarget.nextElementSibling : event.key === "ArrowUp" ? event.currentTarget.previousElementSibling : null;
                if (sibling instanceof HTMLElement) {
                  event.preventDefault();
                  sibling.focus();
                }
              }}
              className={`tap flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-hover focus-visible:bg-hover focus-visible:outline-none ${
                option === value ? "font-semibold text-primary" : "text-ink"
              }`}
            >
              <span className="truncate">{option}</span>
              {option === value && <Check className="h-3.5 w-3.5 shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
