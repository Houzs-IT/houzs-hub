import { Hono } from "hono";
import { getDb } from "../../../db/client";
import { loadUser } from "../../../middleware/dev-auth";
import { mcpDbOf } from "../../../services/mcp/db";
import { withAccountLocked } from "../../../services/account-sessions";
import { consumeCode, createAuthRequest, getClient, hasMcpAccess, issueTokens, pkceS256, readCodeOwner, refreshTokens, registerClient, registerSlots, takeSlots, validRedirectUri } from "../../../services/mcp/store";
import { originOf, isMcpAdmin, plain, type HonoEnv } from "./shared";

export function protectedResourceMetadata(origin: string) {
  return { resource: `${origin}/api/mcp`, authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported: ["erp.read"], resource_name: "Houzs IT Hub" };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/api/mcp/oauth/authorize`,
    token_endpoint: `${origin}/api/mcp/oauth/token`,
    registration_endpoint: `${origin}/api/mcp/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["erp.read"],
  };
}

export const mcpWellKnown = new Hono<HonoEnv>();
mcpWellKnown.get("/oauth-protected-resource", (c) => c.json(protectedResourceMetadata(originOf(c))));
mcpWellKnown.get("/oauth-protected-resource/*", (c) => c.json(protectedResourceMetadata(originOf(c))));
mcpWellKnown.get("/oauth-authorization-server", (c) => c.json(authorizationServerMetadata(originOf(c))));
mcpWellKnown.get("/oauth-authorization-server/*", (c) => c.json(authorizationServerMetadata(originOf(c))));

export const oauthRoutes = new Hono<HonoEnv>();

oauthRoutes.post("/oauth/register", async (c) => {
  const store = mcpDbOf(getDb(c.env));
  let fullSlot: number;
  try {
    fullSlot = await takeSlots(store, registerSlots(c.req.header("cf-connecting-ip") ?? "unknown"));
  } catch (error) {
    console.error("[mcp] register limiter failed:", error);
    return c.json({ error: "temporarily_unavailable", error_description: "Try again in a minute." }, 503);
  }
  if (fullSlot >= 0) return c.json({ error: "slow_down", error_description: "Too many app registrations. Try again later." }, 429, { "Retry-After": "3600" });
  let body: { client_name?: unknown; redirect_uris?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_client_metadata", error_description: "JSON body required" }, 400);
  }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (uris.length === 0 || uris.length > 5 || uris.some((redirectUri) => redirectUri.length > 500 || !validRedirectUri(redirectUri))) {
    return c.json({ error: "invalid_redirect_uri", error_description: "1-5 redirect URIs required: https on claude.ai, claude.com or chatgpt.com, or http://localhost or http://127.0.0.1 (any port)" }, 400);
  }
  const oauthClient = await registerClient(store, typeof body.client_name === "string" ? body.client_name : "AI app", uris);
  return c.json(
    {
      client_id: oauthClient.clientId,
      client_name: oauthClient.clientName,
      redirect_uris: oauthClient.redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_id_issued_at: Math.floor(Date.now() / 1000),
    },
    201,
  );
});

oauthRoutes.get("/oauth/authorize", async (c) => {
  const readQuery = (paramName: string) => c.req.query(paramName) ?? "";
  const clientId = readQuery("client_id");
  const redirectUri = readQuery("redirect_uri");
  if (!clientId || !redirectUri) return plain("Invalid request: missing client or redirect address.");
  const store = mcpDbOf(getDb(c.env));
  const oauthClient = await getClient(store, clientId);
  if (!oauthClient) return plain("This AI app is not registered. Remove the connector and add it again.");
  if (!oauthClient.redirectUris.includes(redirectUri)) return plain("Invalid request: the return address does not match this app.");
  // Clients registered before the host rule still hold other addresses: they must register again.
  if (!validRedirectUri(redirectUri)) return plain("This AI app's return address is not one the hub connects to (Claude, ChatGPT, or an app on your own computer). Remove the connector and add it again.");
  if (readQuery("response_type") !== "code") return plain("Only response_type=code is supported.");
  if (!readQuery("code_challenge") || readQuery("code_challenge_method") !== "S256") return plain("This app must use PKCE (S256).");
  const id = await createAuthRequest(store, { clientId, redirectUri, state: readQuery("state"), codeChallenge: readQuery("code_challenge") });
  return c.redirect(`${originOf(c)}/ai-connect?request=${encodeURIComponent(id)}`, 302);
});

oauthRoutes.post("/oauth/token", async (c) => {
  const contentType = c.req.header("content-type") ?? "";
  let form: Record<string, string | undefined> = {};
  try {
    const parsedBody = contentType.includes("application/json") ? ((await c.req.json()) as Record<string, unknown>) : await c.req.parseBody();
    for (const [key, value] of Object.entries(parsedBody)) if (typeof value === "string") form[key] = value;
  } catch {
    form = {};
  }
  const oauthError = (error: string, description: string, status: 400 | 401 = 400) => c.json({ error, error_description: description }, status, { "Cache-Control": "no-store" });
  const clientId = form.client_id || "";
  const orm = getDb(c.env);
  const store = mcpDbOf(orm);
  if (!clientId || !(await getClient(store, clientId))) return oauthError("invalid_client", "Unknown client", 401);

  let userId: number;
  let issued: Awaited<ReturnType<typeof issueTokens>>;
  if (form.grant_type === "authorization_code") {
    if (!form.code || !form.code_verifier) return oauthError("invalid_request", "code and code_verifier are required");
    const { code, code_verifier: codeVerifier, redirect_uri: redirectUri } = form;
    const codeOwner = await readCodeOwner(store, code);
    if (codeOwner === null) return oauthError("invalid_grant", "Code is invalid, used or expired");
    const exchanged = await withAccountLocked(orm, codeOwner, async (lockedStore) => {
      const authCode = await consumeCode(lockedStore, code);
      if (!authCode || authCode.clientId !== clientId) return "Code is invalid, used or expired";
      if (redirectUri && redirectUri !== authCode.redirectUri) return "redirect_uri mismatch";
      if ((await pkceS256(codeVerifier)) !== authCode.codeChallenge) return "PKCE check failed";
      return issueTokens(lockedStore, codeOwner, clientId);
    });
    if (typeof exchanged === "string") return oauthError("invalid_grant", exchanged);
    userId = codeOwner;
    issued = exchanged;
  } else if (form.grant_type === "refresh_token") {
    if (!form.refresh_token) return oauthError("invalid_request", "refresh_token is required");
    const refreshed = await refreshTokens(store, form.refresh_token, clientId);
    if (!refreshed) return oauthError("invalid_grant", "Refresh token is invalid, revoked or expired");
    userId = refreshed.userId;
    issued = refreshed;
  } else {
    return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token");
  }
  const user = await loadUser(orm, userId);
  if (!user || !user.active || user.mustChangePassword || !(await hasMcpAccess(store, userId, isMcpAdmin(user)))) {
    return oauthError("invalid_grant", "This account may not use the AI connector");
  }
  return c.json(
    { access_token: issued.accessToken, token_type: "Bearer", expires_in: issued.expiresIn, refresh_token: issued.refreshToken, scope: "erp.read" },
    200,
    { "Cache-Control": "no-store", Pragma: "no-cache" },
  );
});
