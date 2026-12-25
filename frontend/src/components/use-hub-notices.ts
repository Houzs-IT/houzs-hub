import { useEffect, useState } from "react";
import { api, json } from "../api/client";

export type HubNotice = { id: number; text: string; link: string; at: string; isRead: boolean };

const CHANGED = "hub-notices";

export function markHubRead(id?: number) {
  return api("/notices/read", json("POST", id ? { id } : {})).then(() => window.dispatchEvent(new Event(CHANGED)));
}

// Notices about the hub itself, for everyone; looked for once a minute while the page is in view.
export function useHubNotices() {
  const [found, setFound] = useState<{ notices: HubNotice[]; unread: number }>({ notices: [], unread: 0 });
  useEffect(() => {
    let isLive = true;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      api<{ notices: HubNotice[]; unread: number }>("/notices", { background: true })
        .then((response) => { if (isLive) setFound(response); })
        .catch(() => {});
    };
    load();
    const intervalId = window.setInterval(load, 60_000);
    window.addEventListener(CHANGED, load);
    document.addEventListener("visibilitychange", load);
    return () => {
      isLive = false;
      window.clearInterval(intervalId);
      window.removeEventListener(CHANGED, load);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);
  return found;
}
