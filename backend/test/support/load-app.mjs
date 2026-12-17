import { register } from "node:module";

register(new URL("./app-loader.mjs", import.meta.url));

// The assembled app's routes, exactly as Hono registered them (index.ts hands the app to the connector on load).
export async function loadAppRoutes() {
  await import("../../src/index.ts");
  const tools = await import("../../src/routes/mcp/connector/tools.ts");
  return { routes: tools.mcpAppRoutes(), tools: tools.TOOLS };
}
