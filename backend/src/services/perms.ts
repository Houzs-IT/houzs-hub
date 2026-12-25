export const PERMISSIONS = [
  { key: "it", label: "IT tickets", hint: "The IT category: List, Board, My queue and every system's tickets" },
  { key: "notifications", label: "Get notifications", hint: "New tickets and tickets nobody has: on the bell, in the unread count, as pop-ups and sounds. Your own tickets always show on your bell. Needs IT tickets too" },
  { key: "delete_tickets", label: "Delete tickets", hint: "Remove a ticket with its comments and files for good, and delete anyone's comment" },
  { key: "users", label: "Manage users", hint: "Add users, reset passwords, switch accounts off" },
  { key: "roles", label: "Manage roles", hint: "Create and rename roles, set permissions, assign roles and overrides" },
  { key: "integrations", label: "See Integrations", hint: "Whether each system is connected to the hub" },
  { key: "accounts_view", label: "See account ownership", hint: "The Account ownership page under Finance: every outside account and who controls it" },
  { key: "accounts_edit", label: "Edit account ownership", hint: "Add, change and remove accounts on the Account ownership page" },
  { key: "billing_view", label: "See system billing", hint: "The System billing pages under Finance: what each service costs and which card pays" },
  { key: "billing_edit", label: "Edit system billing", hint: "Add, change and remove charges, cards and statement lines under System billing" },
  { key: "health_view", label: "See system health", hint: "The System health page: whether each system is up, how fast and which version" },
  { key: "meeting_rooms", label: "Manage meeting rooms", hint: "Add and change the meeting rooms every company shares (seats, hours, rules, closed dates) and see the meetings change log" },
  { key: "health_edit", label: "Edit system health", hint: "Add, change and remove the systems the hub checks, and run a check now" },
] as const;

export type Perm = (typeof PERMISSIONS)[number]["key"];

const KEYS = new Set<string>(PERMISSIONS.map((permission) => permission.key));

export const parsePerms = (stored: string | null | undefined): Perm[] =>
  (stored ?? "").split(",").filter((key): key is Perm => KEYS.has(key));
export const joinPerms = (permissionKeys: unknown): string | null =>
  Array.isArray(permissionKeys) && permissionKeys.every((key) => typeof key === "string" && KEYS.has(key)) ? [...new Set(permissionKeys)].join(",") : null;

export function effective(rolePermissions: string[], allow: string, deny: string): Perm[] {
  const denied = new Set(parsePerms(deny));
  return [...new Set([...rolePermissions.flatMap(parsePerms), ...parsePerms(allow)])].filter((permission) => !denied.has(permission));
}

export interface Account { id: number; active: number; roles: string[]; permAllow: string; permDeny: string }

// True if, after the change, an active user could still manage roles; otherwise nobody could fix permissions from inside the hub.
export function locksOut(users: Account[], rolePerms: Record<string, string>): boolean {
  return !users.some(
    (user) =>
      user.active &&
      effective(user.roles.map((role) => rolePerms[role] ?? ""), user.permAllow, user.permDeny).includes("roles"),
  );
}
