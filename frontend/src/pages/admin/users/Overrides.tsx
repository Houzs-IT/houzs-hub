import { RotateCcw } from "lucide-react";
import type { Perm, PermDef, RoleRow } from "../../../api/client";
import type { UserRow } from "./user-types";

type Override = "inherit" | "allow" | "deny";

export default function Overrides({ u, roles, defs, busy, onSave }: {
  u: UserRow;
  roles: RoleRow[];
  defs: PermDef[];
  busy: boolean;
  onSave: (body: { permAllow: Perm[]; permDeny: Perm[] }) => void;
}) {
  const state = (permission: Perm): Override => (u.permDeny.includes(permission) ? "deny" : u.permAllow.includes(permission) ? "allow" : "inherit");
  function set(permission: Perm, to: Override) {
    const allow = u.permAllow.filter((x) => x !== permission);
    const deny = u.permDeny.filter((x) => x !== permission);
    if (to === "allow") allow.push(permission);
    if (to === "deny") deny.push(permission);
    onSave({ permAllow: allow, permDeny: deny });
  }
  const roleName = roles.map(({ name }) => name).join(", ") || "roles";
  const custom = u.permAllow.length + u.permDeny.length > 0;
  return (
    <div className="rounded-lg border border-line bg-surface-2 p-3 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="text-[13px] font-semibold text-ink">Permissions for {u.name}</div>
        <span className="text-[11.5px] text-ink-subtlest">{busy ? "Saving..." : "Changes save automatically"}</span>
        <button
          className="btn-subtle ml-auto h-7 px-2 text-[12px]"
          disabled={busy || !custom}
          onClick={() => onSave({ permAllow: [], permDeny: [] })}
        >
          <RotateCcw className="h-3.5 w-3.5" /> Reset to {roleName}
        </button>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(20rem,100%),1fr))] gap-2">
        {defs.map((permissionDef) => {
          const fromRole = roles.some(({ permissions }) => permissions.includes(permissionDef.key));
          const overrideState = state(permissionDef.key);
          const on = overrideState === "allow" || (overrideState === "inherit" && fromRole);
          return (
            <div key={permissionDef.key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md border border-line-subtle bg-surface px-3 py-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${on ? "bg-loz-green-ink" : "bg-line-strong"}`}
                    title={on ? "Effective: allowed" : "Effective: not allowed"}
                  />
                  <span className="truncate">{permissionDef.label}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-ink-subtlest">
                  {overrideState === "inherit" ? `Inherited from ${roleName}` : "Custom override"}
                </div>
              </div>
              <div className="inline-flex shrink-0 rounded-md bg-surface-2 p-0.5" role="radiogroup" aria-label={permissionDef.label}>
                {(["inherit", "allow", "deny"] as const).map((option) => (
                  <button
                    key={option}
                    role="radio"
                    aria-checked={overrideState === option}
                    disabled={busy}
                    onClick={() => overrideState !== option && set(permissionDef.key, option)}
                    className={`tap h-6 rounded px-2 text-[12px] capitalize transition-colors disabled:cursor-not-allowed ${
                      overrideState === option
                        ? option === "deny"
                          ? "bg-loz-red font-semibold text-loz-red-ink"
                          : option === "allow"
                            ? "bg-loz-green font-semibold text-loz-green-ink"
                            : "bg-surface font-semibold text-ink shadow-sm"
                        : "text-ink-subtle hover:text-ink"
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
