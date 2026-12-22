// Only https endpoints are followed. Tokens never appear in an error message.

type UnknownRecord = Record<string, unknown>;
export type Fetch = typeof fetch;

export const MCP_PROTOCOL_VERSION = "2025-06-18";
const TIMEOUT_MS = 25_000;

export class McpClientError extends Error {
  readonly code: "unauthorized" | "invalid_grant" | "http" | "protocol";
  constructor(message: string, code: "unauthorized" | "invalid_grant" | "http" | "protocol") {
    super(message);
    this.code = code;
  }
}

const isHttps = (candidateUrl: unknown): candidateUrl is string => {
  try {
    return typeof candidateUrl === "string" && new URL(candidateUrl).protocol === "https:";
  } catch {
    return false;
  }
};

const b64u = (input: ArrayBuffer | Uint8Array) => {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binaryString = "";
  for (const byteValue of bytes) binaryString += String.fromCharCode(byteValue);
  return btoa(binaryString).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export function randomString(bytes = 32): string {
  return b64u(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomString(32);
  const challenge = b64u(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

async function getJson(fetchFn: Fetch, url: string): Promise<UnknownRecord | null> {
  try {
    const response = await fetchFn(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) return null;
    const parsed = (await response.json().catch(() => null)) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as UnknownRecord) : null;
  } catch {
    return null;
  }
}

export type AuthMeta = { resource: string; authorizationEndpoint: string; tokenEndpoint: string; registrationEndpoint: string; scopes: string[] };

export async function discover(mcpUrl: string, fetchFn: Fetch): Promise<AuthMeta> {
  if (!isHttps(mcpUrl)) throw new McpClientError("The connector address must be https.", "protocol");
  const endpoint = new URL(mcpUrl);
  const path = endpoint.pathname.replace(/\/+$/, "");
  const prm = (await getJson(fetchFn, `${endpoint.origin}/.well-known/oauth-protected-resource${path}`)) ?? (await getJson(fetchFn, `${endpoint.origin}/.well-known/oauth-protected-resource`));
  const servers = Array.isArray(prm?.authorization_servers) ? (prm!.authorization_servers as unknown[]) : [];
  const issuer = isHttps(servers[0]) ? (servers[0] as string) : endpoint.origin;
  const issuerUrl = new URL(issuer);
  const issuerPath = issuerUrl.pathname.replace(/\/+$/, "");
  const candidates = [
    ...(issuerPath ? [`${issuerUrl.origin}/.well-known/oauth-authorization-server${issuerPath}`] : []),
    `${issuerUrl.origin}/.well-known/oauth-authorization-server`,
    `${issuerUrl.origin}/.well-known/openid-configuration`,
  ];
  let authServer: UnknownRecord | null = null;
  for (const candidateUrl of candidates) {
    authServer = await getJson(fetchFn, candidateUrl);
    if (authServer) break;
  }
  if (!authServer || !isHttps(authServer.authorization_endpoint) || !isHttps(authServer.token_endpoint)) throw new McpClientError(`Could not find where to sign in for ${endpoint.host}.`, "protocol");
  if (!isHttps(authServer.registration_endpoint)) throw new McpClientError(`${endpoint.host} does not let new apps register (no registration endpoint).`, "protocol");
  return {
    resource: isHttps(prm?.resource) ? (prm!.resource as string) : mcpUrl,
    authorizationEndpoint: authServer.authorization_endpoint as string,
    tokenEndpoint: authServer.token_endpoint as string,
    registrationEndpoint: authServer.registration_endpoint as string,
    scopes: Array.isArray(prm?.scopes_supported) ? (prm!.scopes_supported as unknown[]).map(String) : Array.isArray(authServer.scopes_supported) ? (authServer.scopes_supported as unknown[]).map(String) : [],
  };
}

export async function registerClient(meta: AuthMeta, redirectUri: string, fetchFn: Fetch, clientName = "Houzs IT Hub group report"): Promise<string> {
  const response = await fetchFn(meta.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ client_name: clientName, redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await response.json().catch(() => ({}))) as UnknownRecord;
  if (!response.ok || typeof body.client_id !== "string") throw new McpClientError(`Registering with ${new URL(meta.registrationEndpoint).host} failed (HTTP ${response.status}).`, "http");
  return body.client_id;
}

export function authorizeUrl(params: { meta: AuthMeta; clientId: string; redirectUri: string; state: string; challenge: string }): string {
  const authorizeEndpoint = new URL(params.meta.authorizationEndpoint);
  authorizeEndpoint.searchParams.set("response_type", "code");
  authorizeEndpoint.searchParams.set("client_id", params.clientId);
  authorizeEndpoint.searchParams.set("redirect_uri", params.redirectUri);
  authorizeEndpoint.searchParams.set("state", params.state);
  authorizeEndpoint.searchParams.set("code_challenge", params.challenge);
  authorizeEndpoint.searchParams.set("code_challenge_method", "S256");
  authorizeEndpoint.searchParams.set("resource", params.meta.resource);
  if (params.meta.scopes.length) authorizeEndpoint.searchParams.set("scope", params.meta.scopes.join(" "));
  return authorizeEndpoint.toString();
}

export type TokenSet = { accessToken: string; refreshToken: string | null; expiresAt: string };

async function tokenRequest(tokenEndpoint: string, form: Record<string, string>, fetchFn: Fetch, nowMs: number): Promise<TokenSet> {
  if (!isHttps(tokenEndpoint)) throw new McpClientError("The token endpoint must be https.", "protocol");
  const response = await fetchFn(tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await response.json().catch(() => ({}))) as UnknownRecord;
  if (!response.ok || typeof body.access_token !== "string") {
    const code = typeof body.error === "string" ? body.error : "";
    // Never echo the body: it could carry a token.
    throw new McpClientError(code === "invalid_grant" ? "The sign-in has expired or was revoked: connect this system again." : `The token request failed (HTTP ${response.status}${code ? `, ${code.slice(0, 40)}` : ""}).`, code === "invalid_grant" ? "invalid_grant" : "http");
  }
  const secs = Number(body.expires_in);
  return { accessToken: body.access_token, refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : null, expiresAt: new Date(nowMs + (Number.isFinite(secs) && secs > 0 ? secs : 3600) * 1000).toISOString() };
}

export const exchangeCode = (params: { tokenEndpoint: string; code: string; verifier: string; clientId: string; redirectUri: string; resource: string }, fetchFn: Fetch, nowMs = Date.now()) =>
  tokenRequest(params.tokenEndpoint, { grant_type: "authorization_code", code: params.code, code_verifier: params.verifier, client_id: params.clientId, redirect_uri: params.redirectUri, resource: params.resource }, fetchFn, nowMs);

export const refreshAccess = (params: { tokenEndpoint: string; refreshToken: string; clientId: string; resource: string }, fetchFn: Fetch, nowMs = Date.now()) =>
  tokenRequest(params.tokenEndpoint, { grant_type: "refresh_token", refresh_token: params.refreshToken, client_id: params.clientId, resource: params.resource }, fetchFn, nowMs);

export function parseRpcReply(contentType: string, body: string, id: number): UnknownRecord | null {
  const pick = (value: unknown): UnknownRecord | null => {
    const replyItems = Array.isArray(value) ? value : [value];
    for (const replyItem of replyItems) if (replyItem && typeof replyItem === "object" && (replyItem as UnknownRecord).id === id) return replyItem as UnknownRecord;
    return null;
  };
  if (contentType.includes("text/event-stream")) {
    for (const eventBlock of body.split(/\r?\n\r?\n/)) {
      const eventData = eventBlock
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!eventData) continue;
      try {
        const hit = pick(JSON.parse(eventData));
        if (hit) return hit;
      } catch {
        /* not JSON */
      }
    }
    return null;
  }
  try {
    return pick(JSON.parse(body));
  } catch {
    return null;
  }
}

export type ToolCallResult = { content?: { type: string; text?: string }[]; structuredContent?: UnknownRecord; isError?: boolean };

export async function callTool(mcpUrl: string, accessToken: string, name: string, args: UnknownRecord, fetchFn: Fetch): Promise<ToolCallResult> {
  if (!isHttps(mcpUrl)) throw new McpClientError("The connector address must be https.", "protocol");
  let session = "";
  const post = async (payload: UnknownRecord) => {
    const response = await fetchFn(mcpUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION,
        ...(session ? { "mcp-session-id": session } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401) throw new McpClientError("The system no longer accepts the sign-in.", "unauthorized");
    return response;
  };
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "houzs-it-hub-group-report", version: "1.0.0" } } });
  if (!init.ok) throw new McpClientError(`The connector answered HTTP ${init.status} to initialize.`, "http");
  session = init.headers.get("mcp-session-id") ?? "";
  await init.text().catch(() => "");
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }).then((response) => response.text().catch(() => ""));
  const toolResponse = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });
  if (!toolResponse.ok) throw new McpClientError(`The connector answered HTTP ${toolResponse.status} to ${name}.`, "http");
  const reply = parseRpcReply(toolResponse.headers.get("content-type") ?? "", await toolResponse.text(), 2);
  if (!reply) throw new McpClientError(`The connector's answer to ${name} could not be read.`, "protocol");
  if (reply.error && typeof reply.error === "object") {
    const errorMessage = String((reply.error as UnknownRecord).message ?? "error").slice(0, 200);
    return { content: [{ type: "text", text: errorMessage }], isError: true };
  }
  return (reply.result ?? {}) as ToolCallResult;
}
