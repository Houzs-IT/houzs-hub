import { Hono } from "hono";
import { systemAuth } from "../../middleware/system-auth";
import type { SysApp } from "../../types";
import aiUsage from "./ai-usage";
import health from "./health";
import { sysMeetings } from "./meetings";
import tickets from "./tickets";
import usageCosts from "./usage-costs";

const sys = new Hono<SysApp>();

// Health and usage reports come from a system, not on behalf of a person: they check the key alone and answer before systemAuth.
sys.route("/health", health);
sys.route("/ai-usage", aiUsage);
sys.route("/usage-costs", usageCosts);

sys.use("*", systemAuth);
sys.route("/meetings", sysMeetings);
sys.route("/", tickets);

export default sys;
