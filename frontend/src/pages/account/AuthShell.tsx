import type { ReactNode } from "react";

// The centred card of the pages a person sees before signing in.
export default function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-full place-items-center bg-canvas px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-lg bg-sidebar text-body font-bold tracking-wider text-accent-bright shadow-[inset_0_0_0_1px_rgba(161,106,46,0.35)]">
            HH
          </span>
          <div>
            <div className="text-title-lg font-bold text-ink">Houzs Hub</div>
            <div className="text-micro font-bold uppercase tracking-brand text-accent">ENTERPRISE PORTAL</div>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}
