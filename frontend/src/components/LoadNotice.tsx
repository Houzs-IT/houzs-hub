import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import { forgetPage, hasFailedReads, watchReads } from "../lib/load-failures";

// When the page's own message already says it, only the button is added.
const ALREADY_SAID = /could not be (loaded|read|reached)|could not reach|something went wrong/i;

export default function LoadNotice({ onRetry }: { onRetry: () => void }) {
  const { pathname } = useLocation();
  const isFailed = useSyncExternalStore(watchReads, () => hasFailedReads(pathname));
  const [isSaid, setIsSaid] = useState(false);
  const noticeRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => forgetPage(pathname), [pathname]);
  useEffect(() => {
    const frame = noticeRef.current?.parentElement;
    if (!isFailed || !frame) return setIsSaid(false);
    const checkPage = () => {
      const otherText = [...frame.children].filter((child) => child !== noticeRef.current).map((child) => (child as HTMLElement).innerText).join("\n");
      setIsSaid(ALREADY_SAID.test(otherText));
    };
    checkPage();
    const observer = new MutationObserver(checkPage);
    observer.observe(frame, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [isFailed, pathname]);

  function handleRetry(): void {
    forgetPage(pathname);
    onRetry();
  }

  return (
    <div ref={noticeRef} hidden={!isFailed} className="shrink-0 px-4 pt-3 md:px-8">
      <div role="status" className={isSaid ? "flex justify-end" : "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-warning-bg px-3 py-2 text-body text-warning-text"}>
        {!isSaid && <span className="min-w-0 flex-1">Some information could not be loaded. What you see may not be complete.</span>}
        <button type="button" onClick={handleRetry} className="tap min-h-10 px-1 font-semibold underline">
          Try again
        </button>
      </div>
    </div>
  );
}
