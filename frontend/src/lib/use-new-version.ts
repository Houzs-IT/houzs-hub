import { useCallback, useState } from "react";
import { usePoll } from "./use-poll";

export function useNewVersion() {
  const [isOutdated, setIsOutdated] = useState(false);
  const check = useCallback(() => {
    if (!import.meta.env.PROD || isOutdated) return;
    fetch("/version.json", { cache: "no-store" })
      .then((response) => response.json() as Promise<{ build?: string }>)
      .then((live) => live.build && live.build !== __BUILD_ID__ && setIsOutdated(true))
      .catch(() => {});
  }, [isOutdated]);
  usePoll(check, 60_000);
  return isOutdated;
}
