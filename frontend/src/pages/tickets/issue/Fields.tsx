import { ChevronsUpDown } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useCallback, useRef, useState, type ReactNode } from "react";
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
      <AnimatePresence>
      {isOpen && (
        <ChoiceMenu label={label} choices={choices} value={value} className={`top-full mt-1 ${align === "left" ? "left-0" : "right-0"}`} onPick={handlePick} onClose={close} />
      )}
      </AnimatePresence>
    </div>
  );
}
