import { useEffect, useRef } from "react";

// A box that appears above the row that was pressed is scrolled to and given focus, so it is not missed.
export function useBroughtIntoView<T extends HTMLElement>(shown: unknown) {
  const box = useRef<T>(null);
  useEffect(() => {
    if (!shown) return;
    box.current?.scrollIntoView({ block: "nearest" });
    box.current?.focus({ preventScroll: true });
  }, [shown]);
  return box;
}
