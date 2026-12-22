import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import { findHighlightTarget, withoutHighlight } from "../lib/highlight-match";

const SEARCH_MS = 3000;
const CLASS = "help-highlight";

type Tip = { top: number; left: number };

// Not scrollIntoView: it also scrolls Layout's overflow-hidden <main>, shifting the page under the header.
function scrollToCentre(element: HTMLElement): void {
  for (let panel = element.parentElement; panel; panel = panel.parentElement) {
    const overflowY = getComputedStyle(panel).overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && panel.scrollHeight > panel.clientHeight) {
      const top = element.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop - panel.clientHeight / 2 + element.offsetHeight / 2;
      panel.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      return;
    }
  }
}

// Retries ~3 s while data loads, outlines for ~6 s, then drops ?highlight; never clicks or edits.
export function HighlightFromUrl() {
  const location = useLocation();
  const label = new URLSearchParams(location.search).get("highlight");
  const [tip, setTip] = useState<Tip | null>(null);

  useEffect(() => {
    if (!label) return;
    const started = performance.now();
    let frame = 0;
    let target: HTMLElement | null = null;
    const drop = () => window.history.replaceState(window.history.state, "", withoutHighlight(window.location.href));
    const finish = () => {
      target?.classList.remove(CLASS);
      setTip(null);
    };
    const follow = () => {
      if (!target) return;
      const targetRect = target.getBoundingClientRect();
      setTip({ top: Math.max(4, targetRect.top - 30), left: Math.max(4, targetRect.left) });
      frame = requestAnimationFrame(follow);
    };
    const seek = () => {
      target = findHighlightTarget(document, label);
      if (target) {
        scrollToCentre(target);
        target.classList.add(CLASS);
        target.addEventListener("animationend", () => {
          cancelAnimationFrame(frame);
          finish();
        }, { once: true });
        drop();
        frame = requestAnimationFrame(follow);
        return;
      }
      if (performance.now() - started > SEARCH_MS) {
        drop();
        return;
      }
      frame = requestAnimationFrame(seek);
    };
    frame = requestAnimationFrame(seek);
    return () => {
      cancelAnimationFrame(frame);
      finish();
    };
  }, [label, location.pathname]);

  if (!tip) return null;
  return createPortal(
    <div role="status" aria-live="polite" className="help-highlight-tip" style={{ top: tip.top, left: tip.left }}>
      Here
    </div>,
    document.body,
  );
}
