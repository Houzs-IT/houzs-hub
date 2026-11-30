import { Check, ChevronDown } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { type Status, type User } from "../../../api/client";
import { STATUSES, STATUS_DOT_STYLE, STATUS_LABEL, STATUS_STYLE } from "../../../lib/labels";
import { useOutside } from "../../../components/FilterButton";

export function StatusButton({ status, disabled, onChange }: { status: Status; disabled: boolean; onChange: (s: Status) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useOutside<HTMLDivElement>(open, () => setOpen(false));
  return (
    <div ref={ref} className="relative">
      <button
        disabled={disabled}
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Status: ${STATUS_LABEL[status]}. Change status`}
        className={`btn h-9 px-3.5 ${STATUS_STYLE[status]} hover:brightness-95`}
      >
        <span aria-hidden className={`h-2 w-2 rounded-full ${STATUS_DOT_STYLE[status]}`} />
        {STATUS_LABEL[status]}
        <ChevronDown className="h-4 w-4" />
      </button>
      {open && <div className="fixed inset-0 z-20 bg-black/30 sm:hidden" onClick={() => setOpen(false)} />}
      {open && (
        <div role="menu" className="absolute left-0 top-10 z-30 max-h-[60vh] min-w-[220px] overflow-y-auto overscroll-contain rounded-[10px] border border-transparent bg-overlay py-1.5 shadow-overlay max-sm:fixed max-sm:inset-x-4 max-sm:bottom-4 max-sm:top-auto">
          {STATUSES.map((candidateStatus) => {
            const isCurrent = candidateStatus === status;
            return (
              <button
                key={candidateStatus}
                role="menuitemradio"
                aria-checked={isCurrent}
                onClick={() => {
                  setOpen(false);
                  if (!isCurrent) onChange(candidateStatus);
                }}
                className={`tap flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm hover:bg-hover ${isCurrent ? "font-semibold text-ink" : "text-ink-subtle hover:text-ink"}`}
              >
                <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT_STYLE[candidateStatus]}`} />
                <span className="flex-1">{STATUS_LABEL[candidateStatus]}</span>
                {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// A styled menu instead of <select>, whose drop-down the browser draws unstyled and at its own width.
export function AssigneeField({ value, people, disabled, onPick }: { value: number | null; people: User[]; disabled: boolean; onPick: (id: number | null) => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const ref = useOutside<HTMLDivElement>(isOpen, () => setIsOpen(false));
  const picked = people.find((person) => person.id === value);
  const choices: { id: number | null; name: string }[] = [{ id: null, name: "Unassigned" }, ...people];

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-label="Assignee"
        onClick={() => setIsOpen(!isOpen)}
        className={`inline-select -my-1.5 flex items-center gap-1 ${picked ? "font-semibold" : "text-ink-subtlest"}`}
      >
        <span className="truncate">{picked?.name ?? "Unassigned"}</span>
        <ChevronDown className="ml-auto h-4 w-4 shrink-0 text-ink-subtle" />
      </button>
      {isOpen && (
        <div
          role="listbox"
          aria-label="Assignee"
          className="absolute inset-x-0 top-full z-30 mt-2 max-h-60 overflow-y-auto overscroll-contain rounded-[10px] border border-line bg-overlay py-1.5 shadow-overlay"
        >
          {choices.map((choice) => {
            const isPicked = choice.id === value;
            return (
              <button
                key={choice.id ?? "none"}
                type="button"
                role="option"
                aria-selected={isPicked}
                onClick={() => {
                  setIsOpen(false);
                  if (!isPicked) onPick(choice.id);
                }}
                className={`tap flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-hover ${
                  isPicked ? "font-semibold text-primary" : choice.id ? "text-ink" : "text-ink-subtle"
                }`}
              >
                <span className="truncate">{choice.name}</span>
                {isPicked && <Check className="h-3.5 w-3.5 shrink-0" />}
              </button>
            );
          })}
        </div>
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
        className="inline-select -my-1.5 cursor-text"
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
      {isOpen && suggestions.length > 0 && (
        <div
          id={menuId}
          role="listbox"
          aria-label="Modules"
          className="absolute inset-x-0 top-full z-30 mt-2 max-h-60 overflow-y-auto overscroll-contain rounded-[10px] border border-line bg-overlay py-1.5 shadow-overlay"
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

interface Choice<Value extends string> {
  value: Value;
  label: string;
  mark: ReactNode;
}

interface ChoiceGroupProps<Value extends string> {
  label: string;
  choices: Choice<Value>[];
  value: Value;
  disabled: boolean;
  onPick: (value: Value) => void;
}

export function ChoiceGroup<Value extends string>({ label, choices, value, disabled, onPick }: ChoiceGroupProps<Value>): JSX.Element {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full gap-1 rounded-lg border border-line bg-surface/80 p-1">
      {choices.map((choice) => {
        const isPicked = choice.value === value;
        return (
          <button
            key={choice.value}
            type="button"
            aria-pressed={isPicked}
            disabled={disabled}
            onClick={() => !isPicked && onPick(choice.value)}
            className={`tap flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-md px-3 text-[13px] font-semibold transition-colors motion-reduce:transition-none disabled:opacity-60 ${
              isPicked ? "bg-surface text-ink shadow-stone ring-1 ring-line-strong" : "text-ink-subtle hover:bg-hover"
            }`}
          >
            {choice.mark}
            <span className="truncate">{choice.label}</span>
          </button>
        );
      })}
    </div>
  );
}
