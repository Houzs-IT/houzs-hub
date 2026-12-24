import { Hono } from "hono";
import { devAuth } from "../../middleware/dev-auth";
import { sameOriginWrites } from "../../middleware/same-origin";
import type { Env } from "../../types";
import admin from "./admin";
import brief from "./brief";
import connector, { mcpWellKnown } from "./connector";
import groupReport from "./group-report";

export { setMcpApp } from "./connector";

const mcp = new Hono<{ Bindings: Env }>();

mcp.route("/api/mcp", connector);
mcp.route("/.well-known", mcpWellKnown);

// The connector uses its own OAuth tokens; group-report keeps devAuth inside so its cron /tick (inner secret) answers first.
mcp.use("/api/v1/ai-connector/*", devAuth);
mcp.use("/api/v1/ai-brief/me/*", devAuth);
mcp.use("/api/v1/ai-connector/*", sameOriginWrites);
mcp.use("/api/v1/ai-brief/me/*", sameOriginWrites);
mcp.route("/api/v1/ai-connector", admin);
mcp.route("/api/v1/ai-brief", brief);
mcp.route("/api/v1/group-report", groupReport);

export default mcp;
