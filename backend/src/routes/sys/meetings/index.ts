import { Hono } from "hono";
import { MeetingInputError } from "../../../services/meetings";
import type { SysApp } from "../../../types";
import { bookingRoutes } from "./bookings";
import { peopleRoutes } from "./people";
import { publicRoutes } from "./public";
import { roomRoutes } from "./rooms";

// The ERP vouches for the person via X-Reporter-Id and X-Person-* headers; guests come as X-Reporter-Id: guest, /public/* only.
// X-Can-Manage-Rooms: 1 means the ERP granted the user "Manage meeting rooms".

// No sign-in of their own: sysMeetings puts the ERP key check in front, portalMeetings.ts the IT Support session.
const app = new Hono<SysApp>();

app.onError((err, c) => {
  if (err instanceof MeetingInputError) return c.json({ error: err.message }, 400);
  throw err;
});

app.route("/", peopleRoutes);
app.route("/", bookingRoutes);
app.route("/", roomRoutes);
app.route("/", publicRoutes);

// Guests may only reach /public (and /mail, so a guest booking can send its emails); everything else needs a signed-in person.
export const meetingsCore = app;
export const sysMeetings = new Hono<SysApp>();
sysMeetings.use("*", async (c, next) => {
  if (c.req.header("X-Reporter-Id")?.trim() === "guest" && !c.req.path.includes("/meetings/public/") && !c.req.path.includes("/meetings/mail/")) return c.json({ error: "Not allowed for guests" }, 403);
  await next();
});
sysMeetings.route("/", app);

