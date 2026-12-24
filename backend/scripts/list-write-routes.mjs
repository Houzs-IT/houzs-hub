// Read-only: every write route the assembled app registers, joined to its write-catalog entry.
// Touches no database. Run from backend/:
//   node --experimental-strip-types --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --disable-warning=ExperimentalWarning scripts/list-write-routes.mjs
import { loadAppRoutes } from "../test/support/load-app.mjs";
import { WRITE_CATALOG } from "../src/services/mcp/write-catalog.ts";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// The portal forwards /api/v1/meetings/* to the meetings code, so each forwarded path counts once more under the portal.
const SYS_MEETINGS = "/api/v1/sys/meetings";
const PORTAL_MEETINGS = "/api/v1/meetings";
const NOT_FORWARDED = [/^\/directory/, /^\/public/];

function plainPath(path) {
  let plain = "";
  for (let index = 0; index < path.length; index++) {
    if (path[index] !== "{") {
      plain += path[index];
      continue;
    }
    let depth = 1;
    while (depth > 0 && ++index < path.length) depth += path[index] === "{" ? 1 : path[index] === "}" ? -1 : 0;
  }
  return plain;
}

const { routes } = await loadAppRoutes();
const registered = new Set();
for (const route of routes) {
  if (!WRITE_METHODS.has(route.method)) continue;
  const path = plainPath(route.path);
  registered.add(`${route.method} ${path}`);
  if (path.startsWith(`${SYS_MEETINGS}/`)) {
    const rest = path.slice(SYS_MEETINGS.length);
    if (!NOT_FORWARDED.some((pattern) => pattern.test(rest))) registered.add(`${route.method} ${PORTAL_MEETINGS}${rest}`);
  }
}

const entryByRoute = new Map(WRITE_CATALOG.map((entry) => [`${entry.method} ${entry.path}`, entry]));
const rows = [...registered].sort().map((route) => {
  const entry = entryByRoute.get(route);
  return { route, tier: entry?.tier ?? "NO ENTRY", module: entry?.module ?? "", actionId: entry?.id ?? "NO ENTRY", reason: entry?.reason ?? "" };
});

const pad = (text, width) => String(text).padEnd(width);
console.log(`${pad("METHOD PATH", 58)} ${pad("TIER", 9)} ${pad("MODULE", 14)} ACTION ID`);
for (const row of rows) console.log(`${pad(row.route, 58)} ${pad(row.tier, 9)} ${pad(row.module, 14)} ${row.actionId}`);

const countOf = (tier) => rows.filter((row) => row.tier === tier).length;
console.log("");
console.log(`write routes registered: ${rows.length}`);
console.log(`proposable through MCP:  ${countOf("normal") + countOf("high")} (normal ${countOf("normal")}, high risk ${countOf("high")})`);
console.log(`closed on purpose:       ${countOf("excluded")}`);
console.log(`no catalog entry:        ${countOf("NO ENTRY")}`);
console.log("");
console.log("Closed routes and why:");
for (const row of rows.filter((candidate) => candidate.tier === "excluded")) console.log(`  ${pad(row.actionId, 34)} ${row.reason}`);
