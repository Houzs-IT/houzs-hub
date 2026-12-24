import { createContext, useContext } from "react";
import type { Colleague, SystemRow, User } from "../api/client";

export type Stats = { active_by_system: Record<string, number>; my_active: number; unread_notifications: number };

export type HubContextValue = {
  me: User;
  // After the user renames themselves, so the sidebar and assignee lists follow.
  setMe: (me: User) => void;
  users: Colleague[];
  systems: SystemRow[];
  stats: Stats;
  version: number;
  changedCode: string | null;
  refresh: (code?: string) => void;
};
export const HubContext = createContext<HubContextValue | null>(null);
export const useHub = () => useContext(HubContext)!;
