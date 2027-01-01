export const PAGE_NAMES: Record<string, string> = {
  "/tickets": "List",
  "/board": "Board",
  "/queue": "My queue",
  "/notifications": "Notifications",
  "/reports": "Reports",
  "/users": "Users",
  "/account": "My account",
  "/meetings": "Meetings",
  "/integrations": "Integrations",
  "/health": "System health",
  "/maintenance": "Maintenance",
  "/billing": "System billing",
  "/roles": "Roles",
  "/ai-connector": "AI Connector",
  "/group-report": "Group report",
  "/audit": "Audit trail",
};

export function pageLabel(page: string | null) {
  if (!page) return "";
  const url = new URL(page, "http://x");
  const ticket = url.pathname.match(/^\/tickets\/([^/]+)$/)?.[1] ?? url.searchParams.get("selected");
  if (ticket) return decodeURIComponent(ticket);
  const name = PAGE_NAMES[url.pathname] ?? url.pathname;
  const system = url.searchParams.get("system");
  return system ? `${name} · ${system}` : name;
}
