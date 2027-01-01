import { Hono } from "hono";
import { systemAuth } from "../../middleware/system-auth";
import type { SysApp } from "../../types";
import aiUsage from "./ai-usage";
import health from "./health";
import healthDetails from "./health-details";
import { sysMeetings } from "./meetings";
import pageSpeed from "./page-speed";
import tickets from "./tickets";
import usageCosts from "./usage-costs";

const sys = new Hono<SysApp>();

// Health, usage and page speed reports are not reporter calls: they check the key alone and answer before systemAuth.
sys.route("/health/details", healthDetails);
sys.route("/health", health);
sys.route("/page-speed", pageSpeed);
sys.route("/ai-usage", aiUsage);
sys.route("/usage-costs", usageCosts);

sys.use("*", systemAuth);
sys.route("/meetings", sysMeetings);
sys.route("/", tickets);

export default sys;
