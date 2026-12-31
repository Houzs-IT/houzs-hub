import { useLocation } from "react-router-dom";
import { useNewVersion, useVersionOnPageChange } from "../lib/use-new-version";

const BUTTON = "tap min-h-10 rounded-md px-2 font-semibold underline underline-offset-2 hover:no-underline";
// The pages drawn without the portal layout, which holds the bar for every other page.
const OUTSIDE_LAYOUT = /^\/(login|forgot-password|reset-password|ai-connect|book\/)/;

export default function VersionBar() {
  const { isBarShown, isSelfApplying, postpone, refreshNow } = useNewVersion();
  if (!isBarShown) return null;
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-primary px-4 py-1.5 text-body text-primary-on">
      <span>{isSelfApplying ? "A newer version is ready. It will load by itself when you are free." : "A newer version is ready."}</span>
      <button type="button" className={BUTTON} onClick={refreshNow}>
        Refresh now
      </button>
      <button type="button" className={BUTTON} onClick={postpone}>
        Later
      </button>
    </div>
  );
}

// Sits after the routes, so the new page has said what it holds before the version is applied.
export function VersionWatch() {
  const { pathname } = useLocation();
  useVersionOnPageChange(pathname);
  return OUTSIDE_LAYOUT.test(pathname) ? <FloatingVersionBar /> : null;
}

export function FloatingVersionBar() {
  return (
    <div className="fixed inset-x-0 bottom-0 z-50">
      <VersionBar />
    </div>
  );
}
