import type { Perm } from "../../../api/client";

export type UserRow = {
  id: number;
  email: string | null;
  username: string | null;
  name: string;
  roles: string[];
  permAllow: Perm[];
  permDeny: Perm[];
  active: number;
  lockedUntil: string | null;
  lastSeenAt: string | null;
  groupReportSystems: string[];
  hasTwoStep?: boolean;
};
