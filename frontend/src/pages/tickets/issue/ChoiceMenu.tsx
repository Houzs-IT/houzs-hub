import { Check } from "lucide-react";
import * as m from "motion/react-m";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { MENU_MOTION } from "../../../lib/motion-presets";

export interface MenuChoice<Value> {
  value: Value;
  label: string;
  mark?: ReactNode;
}

interface ChoiceMenuProps<Value> {
  label: string;
  heading?: string;
  choices: MenuChoice<Value>[];
  value: Value;
  className: string;
  onPick: (value: Value) => void;
  onClose: () => void;
}

export function moveMenuFocus(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const buttons = [...event.currentTarget.querySelectorAll("button")];
  const current = buttons.findIndex((button) => button === document.activeElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  buttons[(current + step + buttons.length) % buttons.length]?.focus();
}

export function ChoiceMenu<Value extends string | number | null>({ label, heading, choices, value, className, onPick, onClose }: ChoiceMenuProps<Value>): JSX.Element {
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => menuRef.current?.querySelector<HTMLElement>("[aria-checked=true]")?.focus(), []);

  return (
    <>
      <div className="fixed inset-0 z-20 bg-black/30 sm:hidden" onClick={onClose} />
      <m.div
        {...MENU_MOTION}
        ref={menuRef}
        role="menu"
        aria-label={label}
        onKeyDown={moveMenuFocus}
        className={`absolute z-30 max-h-[min(60vh,360px)] min-w-[220px] overflow-y-auto overscroll-contain rounded-[10px] bg-overlay p-1.5 shadow-overlay max-sm:fixed max-sm:inset-x-4 max-sm:bottom-4 max-sm:top-auto ${className}`}
      >
        {heading && <p className="px-2.5 py-1 text-meta text-ink-subtlest">{heading}</p>}
        {choices.map((choice) => {
          const isPicked = choice.value === value;
          return (
            <button
              key={String(choice.value)}
              type="button"
              role="menuitemradio"
              aria-checked={isPicked}
              onClick={() => onPick(choice.value)}
              className={`tap flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-body text-ink hover:bg-surface-2 ${isPicked ? "font-semibold" : ""}`}
            >
              {choice.mark}
              <span className="min-w-0 flex-1 truncate">{choice.label}</span>
              {isPicked && <Check className="tick h-4 w-4 shrink-0 text-primary" />}
            </button>
          );
        })}
      </m.div>
    </>
  );
}
