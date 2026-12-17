// Lets a test import the whole Worker app in Node: wrangler resolves "./x" to x.ts or x/index.ts, and cloudflare:workers exists only there.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DURABLE_OBJECT_STUB = "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "cloudflare:workers") return { url: DURABLE_OBJECT_STUB, shortCircuit: true };
  const isRelative = specifier.startsWith(".");
  if (isRelative && context.parentURL?.startsWith("file:") && !/\.(ts|mjs|js|json)$/.test(specifier)) {
    for (const suffix of [".ts", "/index.ts"]) {
      const candidate = new URL(specifier.replace(/\/$/, "") + suffix, context.parentURL);
      if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
