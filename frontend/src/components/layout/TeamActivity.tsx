import { Users } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import type { User } from "../../api/client";
import { Avatar } from "../Bits";
import { MENU_MOTION } from "../../lib/motion-presets";
import { useOutside } from "../FilterButton";
import { pageLabel } from "./page-label";

// Matches the server: check-ins every 60s, last-seen written at most once a minute.
const ACTIVE_SECONDS = 150;

type Teammate = User & { page: string | null; idleSeconds: number };

export default function TeamActivity({ teammates, canManage }: { teammates: Teammate[]; canManage: boolean }) {
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  const ref = useOutside<HTMLDivElement>(isOpen, close);
  const active = teammates.filter((teammate) => teammate.idleSeconds < ACTIVE_SECONDS);
  const away = teammates.filter((teammate) => teammate.idleSeconds >= ACTIVE_SECONDS);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setIsOpen((open) => !open)}
        className="relative grid h-10 w-10 place-items-center rounded-md text-ink-subtle transition-colors hover:bg-hover hover:text-ink"
        aria-label={`Team activity, ${active.length} online`}
        aria-expanded={isOpen}
      >
        <Users className="h-[18px] w-[18px]" />
        {active.length > 0 && (
          <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-loz-green-ink px-1 text-micro font-bold leading-none text-surface">
            {active.length}
          </span>
        )}
      </button>

      <AnimatePresence>
      {isOpen && (
        <m.div {...MENU_MOTION} className="absolute right-0 top-full origin-top-right z-50 mt-1 w-[min(340px,calc(100vw-32px))] overflow-hidden rounded-[10px] border border-transparent bg-overlay text-ink shadow-overlay max-sm:fixed max-sm:inset-x-4 max-sm:bottom-4 max-sm:top-auto max-sm:w-auto">
          <div className="flex items-center gap-2 bg-primary px-4 py-3 text-primary-on">
            <span className="flex-1 text-label font-bold uppercase tracking-brand">Team activity</span>
            <span className="flex items-center gap-1.5 rounded-full bg-loz-green-ink px-2 py-0.5 text-micro font-bold uppercase text-surface">
              <span className="h-1.5 w-1.5 rounded-full bg-surface" />
              {active.length} online
            </span>
            {away.length > 0 && (
              <span className="flex items-center gap-1.5 rounded-full bg-surface-dim px-2 py-0.5 text-micro font-bold uppercase text-ink-subtle">
                <span className="h-1.5 w-1.5 rounded-full bg-ink-subtle" />
                {away.length} away
              </span>
            )}
          </div>
          <div className="max-h-[60vh] overflow-y-auto overscroll-contain">
            {teammates.length === 0 && <div className="px-4 py-8 text-center text-sm text-ink-subtle">Nobody else is online</div>}
            {active.length > 0 && <TeammateGroup label="Active now" teammates={active} isActive onPick={close} />}
            {away.length > 0 && <TeammateGroup label="Away" teammates={away} isActive={false} onPick={close} />}
          </div>
          {canManage && (
            <div className="flex justify-end border-t border-line px-4 py-2.5 text-label">
              <Link to="/users" onClick={close} className="tap font-bold uppercase tracking-wide text-primary hover:underline">
                Manage access
              </Link>
            </div>
          )}
        </m.div>
      )}
      </AnimatePresence>
    </div>
  );
}

function TeammateGroup({ label, teammates, isActive, onPick }: { label: string; teammates: Teammate[]; isActive: boolean; onPick: () => void }) {
  return (
    <div className="border-b border-line py-2 last:border-b-0">
      <div className="px-4 py-1">
        <span
          className={`rounded-full px-2 py-0.5 text-micro font-bold uppercase tracking-brand ${
            isActive ? "bg-loz-green text-loz-green-ink" : "bg-surface-dim text-ink-subtle"
          }`}
        >
          {label}
        </span>
      </div>
      {teammates.map((teammate) => (
        <Link
          key={teammate.id}
          to={teammate.page ?? "/tickets"}
          onClick={onPick}
          className="flex min-h-10 items-center gap-3 px-4 py-2 hover:bg-hover"
          title={`Go to what ${teammate.name} is reading`}
        >
          <span className={`relative flex ${isActive ? "" : "opacity-60"}`}>
            <Avatar name={teammate.name} size={32} />
            <span
              className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-overlay ${
                isActive ? "bg-loz-green-ink" : "border-2 border-ink-subtle bg-overlay"
              }`}
            />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body font-semibold">{teammate.name}</span>
            <span className="block truncate text-label text-ink-subtle">{pageLabel(teammate.page)}</span>
          </span>
          <span className={`shrink-0 text-micro font-bold uppercase tabular-nums ${isActive ? "text-loz-green-ink" : "text-ink-subtle"}`}>
            {isActive ? "Now" : `${Math.floor(teammate.idleSeconds / 60)}m idle`}
          </span>
        </Link>
      ))}
    </div>
  );
}
