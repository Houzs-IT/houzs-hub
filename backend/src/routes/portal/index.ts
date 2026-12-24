import { Hono } from "hono";
import { devAuth } from "../../middleware/dev-auth";
import { sameOriginWrites } from "../../middleware/same-origin";
import type { Env } from "../../types";
import auth from "./auth";
import dev from "./dev";
import { portalMeetings, publicMeetings } from "./meetings";

const portal = new Hono<{ Bindings: Env }>();

portal.route("/auth", auth);
portal.route("/public/meetings", publicMeetings);

// Scoped to these two trees: a blanket "*" here would also catch /sys and the AI Connector routes under /api/v1.
portal.use("/dev/*", devAuth);
portal.use("/meetings/*", devAuth);
portal.use("/dev/*", sameOriginWrites);
portal.use("/meetings/*", sameOriginWrites);
portal.route("/dev", dev);
portal.route("/meetings", portalMeetings);

export default portal;
