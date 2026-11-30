import { and, between, eq, sql } from "drizzle-orm";
import { schema, type DB } from "../db/client";
import { BILLING_SYSTEMS } from "../db/schema";
import type { Env } from "../types";

const VENDOR = "Anthropic";
const DAYS_BACK = 40; // re-read the last 40 days: costs can settle a day or two late

type Page<T> = { data: T[]; has_more: boolean; next_page?: string | null; last_id?: string | null };
type Workspace = { id: string; name: string };
type CostBucket = { starting_at: string; results: { amount: string; workspace_id: string | null }[] };

export class UsageSetupError extends Error {}

async function get<T>(env: Env, path: string): Promise<T> {
  const base = env.ANTHROPIC_ADMIN_BASE_URL || "https://api.anthropic.com";
  const response = await fetch(base + path, {
    headers: { "x-api-key": env.ANTHROPIC_ADMIN_KEY!, "anthropic-version": "2026-10-21", "User-Agent": "HouzsITHub/1.0" },
  });
  if (response.status === 401 || response.status === 403) throw new UsageSetupError("Anthropic refused the admin key: check ANTHROPIC_ADMIN_KEY on the hub");
  if (!response.ok) throw new Error(`Anthropic ${path.split("?")[0]}: HTTP ${response.status}`);
  return (await response.json()) as T;
}

const ymd = (date: Date) => date.toISOString().slice(0, 10);

export async function syncAnthropicCosts(env: Env, db: DB): Promise<{ workspaces: number; days: number }> {
  if (!env.ANTHROPIC_ADMIN_KEY) throw new UsageSetupError("The hub has no Anthropic admin key yet (ANTHROPIC_ADMIN_KEY)");
  const now = new Date().toISOString();

  // Matched to a system by name (e.g. "Hookka"); archived workspaces too, their past costs are still reported.
  const workspaces: Workspace[] = [];
  for (let after = ""; ; ) {
    const page = await get<Page<Workspace>>(env, `/v1/organizations/workspaces?limit=100&include_archived=true${after ? `&after_id=${after}` : ""}`);
    workspaces.push(...page.data);
    if (!page.has_more || !page.last_id) break;
    after = page.last_id;
  }
  const bySystemName = new Map(BILLING_SYSTEMS.map(([code, name]) => [name.toLowerCase(), code as string]));
  const rows = [{ id: "", name: "Default" }, ...workspaces].map((workspace) => ({
    vendor: VENDOR,
    workspaceId: workspace.id,
    name: workspace.name,
    systemCode: bySystemName.get(workspace.name.toLowerCase()) ?? "",
    updatedAt: now,
    updatedBy: "anthropic sync",
  }));
  await db
    .insert(schema.vendorWorkspaces)
    .values(rows)
    .onConflictDoUpdate({
      target: [schema.vendorWorkspaces.vendor, schema.vendorWorkspaces.workspaceId],
      set: { name: sql`excluded.name`, updatedAt: now },
    });

  // Amounts come in cents as decimal strings.
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - DAYS_BACK);
  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  end.setUTCDate(end.getUTCDate() + 1);
  const cents = new Map<string, number>(); // "day|workspace" -> cents
  for (let page = ""; ; ) {
    const costPage = await get<Page<CostBucket>>(
      env,
      `/v1/organizations/cost_report?starting_at=${start.toISOString()}&ending_at=${end.toISOString()}&group_by[]=workspace_id&bucket_width=1d&limit=31${page ? `&page=${encodeURIComponent(page)}` : ""}`,
    );
    for (const bucket of costPage.data) {
      for (const result of bucket.results) {
        const dayWorkspaceKey = `${bucket.starting_at.slice(0, 10)}|${result.workspace_id ?? ""}`;
        cents.set(dayWorkspaceKey, (cents.get(dayWorkspaceKey) ?? 0) + Number(result.amount));
      }
    }
    if (!costPage.has_more || !costPage.next_page) break;
    page = costPage.next_page;
  }

  const days = [...cents.entries()].filter(([, centsAmount]) => centsAmount !== 0).map(([dayWorkspaceKey, centsAmount]) => {
    const [day, workspaceId] = dayWorkspaceKey.split("|");
    return { day: day!, vendor: VENDOR, workspaceId: workspaceId!, usd: (centsAmount / 100).toFixed(6) };
  });
  // The re-read window is replaced whole, so a corrected or removed cost does not linger.
  await db.transaction(async (tx) => {
    await tx.delete(schema.usageCosts).where(and(eq(schema.usageCosts.vendor, VENDOR), between(schema.usageCosts.day, ymd(start), ymd(end))));
    if (days.length) await tx.insert(schema.usageCosts).values(days);
  });
  return { workspaces: workspaces.length, days: new Set(days.map((costDay) => costDay.day)).size };
}
