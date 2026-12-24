import { createMiddleware } from "hono/factory";

export const HSTS = "max-age=31536000; includeSubDomains";
export const API_CSP = "default-src 'none'; frame-ancestors 'self'";
// The Worker's own small HTML pages (unsubscribe, sign-in messages): inline styles and a same-origin form, nothing else.
export const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";

// frame-ancestors 'self', not 'none': the AI Connector page shows a group report from /api in an iframe.
export const securityHeaders = createMiddleware(async (c, next) => {
  await next();
  if (c.res.status === 101) return;
  // A response passed through from fetch() or R2 can have read-only headers: copy it once so they can be added.
  try {
    c.res.headers.set("X-Content-Type-Options", c.res.headers.get("X-Content-Type-Options") ?? "nosniff");
  } catch {
    c.res = new Response(c.res.body, c.res);
  }
  const headers = c.res.headers;
  const setIfMissing = (name: string, value: string) => {
    if (!headers.has(name)) headers.set(name, value);
  };
  setIfMissing("Strict-Transport-Security", HSTS);
  setIfMissing("X-Content-Type-Options", "nosniff");
  setIfMissing("X-Frame-Options", "SAMEORIGIN");
  setIfMissing("Referrer-Policy", "strict-origin-when-cross-origin");
  setIfMissing("Content-Security-Policy", (headers.get("Content-Type") ?? "").includes("text/html") ? HTML_CSP : API_CSP);
});
