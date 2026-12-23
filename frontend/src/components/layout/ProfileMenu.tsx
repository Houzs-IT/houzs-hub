import { LogOut, Moon, Sun, UserCog } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import type { User } from "../../api/client";
import { useTheme } from "../../lib/theme";
import { Avatar } from "../Bits";
import { MENU_MOTION } from "../../lib/motion-presets";
import { useOutside } from "../FilterButton";

export default function ProfileMenu({ me, onSignOut }: { me: User; onSignOut: () => void }) {
  const { theme, toggle } = useTheme();
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  const ref = useOutside<HTMLDivElement>(isOpen, close);
  const itemClass = "tap flex min-h-11 w-full sm:min-h-10 items-center gap-2.5 px-4 text-left text-body hover:bg-hover";

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setIsOpen((open) => !open)}
        className="flex h-10 items-center gap-2.5 rounded-md px-1.5 transition-colors hover:bg-hover"
        aria-label="My account menu"
        aria-expanded={isOpen}
      >
        <span className="relative flex">
          <Avatar name={me.name} size={30} />
          <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-loz-green-ink ring-2 ring-surface" />
        </span>
        <span /* ds-allow-hardcode */ className="hidden min-w-0 max-w-[160px] text-left sm:block">
          <span className="block truncate text-body font-bold leading-tight text-ink">{me.name}</span>
          <span className="block truncate text-label leading-tight text-ink-subtle">{me.roleName ?? me.email ?? me.username}</span>
        </span>
      </button>

      <AnimatePresence>
      {isOpen && (
        <m.div {...MENU_MOTION} /* ds-allow-hardcode */ role="menu" className="absolute right-0 top-full origin-top-right z-50 mt-1 w-[min(240px,calc(100vw-32px))] rounded-[10px] border border-transparent bg-overlay py-1.5 text-ink shadow-overlay">
          <div className="border-b border-line px-4 pb-2 pt-1">
            <div className="truncate text-body font-semibold">{me.name}</div>
            <div className="truncate text-label text-ink-subtle">{me.email ?? me.username}</div>
          </div>
          <Link to="/account" onClick={close} className={itemClass} role="menuitem">
            <UserCog className="h-4 w-4 text-ink-subtle" /> My account
          </Link>
          <button onClick={toggle} className={itemClass} role="menuitem">
            {theme === "dark" ? <Sun className="h-4 w-4 text-ink-subtle" /> : <Moon className="h-4 w-4 text-ink-subtle" />}
            {theme === "dark" ? "Light theme" : "Dark theme"}
          </button>
          <button onClick={onSignOut} className={itemClass} role="menuitem">
            <LogOut className="h-4 w-4 text-ink-subtle" /> Sign out
          </button>
        </m.div>
      )}
      </AnimatePresence>
    </div>
  );
}
