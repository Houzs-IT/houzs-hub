import type { DB } from "./db/client";
import type { User } from "./db/schema";
import type { LiveRoom } from "./live";
import type { MaintenanceSwitch } from "./maintenance";
import type { Perm } from "./services/perms";

export interface Env {
  HYPERDRIVE: Hyperdrive;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  LIVE: DurableObjectNamespace<LiveRoom>;
  MAINTENANCE: DurableObjectNamespace<MaintenanceSwitch>;
  SESSION_SECRET?: string;
  // Account ids, comma separated: people who may always switch a system to maintenance, beside everybody in IT, and whose account nobody else can change.
  MAINTENANCE_OWNERS?: string;
  // Only for local tests against a stand-in: JSON of status addresses by system code; unset in production.
  MAINTENANCE_STATUS_URLS?: string;
  // Optional: base64 of 32 bytes. Set = authenticator keys of 2-step sign-in are stored sealed.
  TOTP_ENCRYPTION_KEY?: string;
  // sk-ant-admin... key of the company organisation; read-only use.
  ANTHROPIC_ADMIN_KEY?: string;
  // Supabase access token, read-only on the organisations' usage. Missing = the traffic check is off.
  SUPABASE_USAGE_TOKEN?: string;
  // Only for local tests against a stand-in; unset in production.
  SUPABASE_API_BASE_URL?: string;
  // No key means no alerts; nothing else depends on it.
  RESEND_API_KEY?: string;
  HEALTH_ALERT_TO?: string;
  HEALTH_ALERT_FROM?: string;
  // Only for local tests against a stand-in; unset in production.
  ANTHROPIC_ADMIN_BASE_URL?: string;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_MEET_OWNER?: string;
  // Only for local tests against a stand-in Google; unset in production.
  GOOGLE_TOKEN_URL?: string;
  GOOGLE_MEET_API_BASE?: string;
  // JSON maps by system code: sender per ERP and "Open in the ERP" URLs, e.g. {"HC": "https://erp.houzscentury.com"}.
  MEETING_MAIL_FROM_BY_SYSTEM?: string;
  MEETING_MAIL_FROM?: string;
  MEETING_ERP_URLS?: string;
  // Where the meeting emails' logos are served (frontend/public/mail); local runs point it at wrangler dev.
  MEETING_LOGO_BASE?: string;
  // Sender falls back to HEALTH_ALERT_FROM; HUB_ORIGIN is the public address in email links and the OAuth callback.
  BRIEF_MAIL_FROM?: string;
  HUB_ORIGIN?: string;
  // AES-GCM key for the systems' OAuth tokens, any long random string; missing = feature says "not configured".
  GROUP_REPORT_KEY?: string;
  // GitHub tokens with Actions: write, per org, so the cron can start each ERP's Mail Sync. The backup check reads runs with them.
  GH_DISPATCH_TOKEN_HOUZS_CENTURY?: string;
  GH_DISPATCH_TOKEN_HOUZS_IT?: string;
}

export type SysVars = { systemCode: string; reporterId: string };
// db: the client devAuth opened, reused by the route so a request holds one connection pool, not two.
export type DevUser = User & { roles: string[]; roleName: string; perms: Perm[] };
// viaMcp: the request is the AI Connector's in-process read (routes/mcp/connector/), not a browser session.
// aiApproved: the person's own session, running an AI connector proposal they approved in the hub (approvals.ts).
export type DevVars = { user: DevUser; db: DB; viaMcp?: boolean; aiApproved?: boolean };

export type SysApp = { Bindings: Env; Variables: SysVars };
export type DevApp = { Bindings: Env; Variables: DevVars };
