import { Check } from "lucide-react";
import type { RoleRow } from "../../../api/client";

interface RolePickerProps {
  label: string;
  roles: RoleRow[];
  selected: string[];
  isDisabled: boolean;
  disabledReason?: string;
  onChange: (next: string[]) => void;
}

export default function RolePicker({ label, roles, selected, isDisabled, disabledReason, onChange }: RolePickerProps) {
  function toggle(key: string): void {
    onChange(selected.includes(key) ? selected.filter((roleKey) => roleKey !== key) : [...selected, key].sort());
  }
  return (
    <div role="group" aria-label={label} title={disabledReason} className="flex flex-wrap gap-1.5">
      {roles.map((role) => {
        const isSelected = selected.includes(role.key);
        const isLastSelected = isSelected && selected.length === 1;
        return (
          <button
            key={role.key}
            type="button"
            aria-pressed={isSelected}
            disabled={isDisabled || isLastSelected}
            title={isLastSelected && !isDisabled ? "A user needs at least one role" : undefined}
            onClick={() => toggle(role.key)}
            className={`tap inline-flex items-center gap-1 rounded-md border px-2.5 text-[12.5px] font-semibold transition-colors disabled:cursor-not-allowed max-sm:min-h-10 sm:h-7 ${
              isSelected ? "border-primary bg-primary-soft text-primary" : "border-line text-ink-subtle hover:bg-hover"
            } ${isDisabled ? "opacity-60" : ""}`}
          >
            {isSelected && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
            {role.name}
          </button>
        );
      })}
    </div>
  );
}
