import { useEffect, useSyncExternalStore } from "react";
import { addWorkProbe, startVersionWatch, type VersionState } from "./version-update";

const NO_NEW_VERSION: VersionState = { isNewer: false, isBarShown: false, isSelfApplying: false };
let versionWatch: ReturnType<typeof startVersionWatch> | null = null;

// Called once before the app is drawn, so the first save and the first typed letter are seen.
export function watchForNewVersion(): void {
  versionWatch ??= startVersionWatch(window, document, __BUILD_ID__);
}

const subscribe = (watcher: () => void): (() => void) => versionWatch?.watch(watcher) ?? (() => {});

export function useNewVersion() {
  const state = useSyncExternalStore(subscribe, () => versionWatch?.getState() ?? NO_NEW_VERSION);
  return { ...state, postpone: () => versionWatch?.postpone(), refreshNow: () => versionWatch?.refreshNow() };
}

export function useVersionOnPageChange(path: string, ticket: string | null): void {
  useEffect(() => void versionWatch?.openPage(path, ticket), [path, ticket]);
}

export function useHeldWork(isHeld: boolean): void {
  useEffect(() => (isHeld ? addWorkProbe(() => true) : undefined), [isHeld]);
}
