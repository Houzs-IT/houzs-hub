import { DurableObject } from "cloudflare:workers";
import type { Env } from "./types";

// Released on its own before anything uses it: Cloudflare cannot roll a Worker back past the release that adds a class.
export class MaintenanceSwitch extends DurableObject<Env> {}
