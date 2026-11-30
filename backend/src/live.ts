import { DurableObject } from "cloudflare:workers";
import { createMiddleware } from "hono/factory";
import type { Env } from "./types";

// ponytail: one global room; shard by system if open tabs ever reach the thousands.
export class LiveRoom extends DurableObject {
  async fetch() {
    const [browserSocket, serverSocket] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(serverSocket);
    return new Response(null, { status: 101, webSocket: browserSocket });
  }

  broadcast(message: string) {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(message);
      } catch {}
    }
  }

  webSocketMessage() {}

  webSocketClose(socket: WebSocket) {
    try {
      socket.close();
    } catch {}
  }
}

export const getLiveRoom = (rooms: DurableObjectNamespace<LiveRoom>) => rooms.get(rooms.idFromName("hub"));

// `code` names the one ticket that changed; no code (nightly auto-close) means many.
export const notifyTicketsChanged = (rooms: DurableObjectNamespace<LiveRoom>, code?: string) =>
  getLiveRoom(rooms).broadcast(JSON.stringify({ type: "tickets.changed", code }));

export const broadcastTicketChanges = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  await next();
  if (c.req.method === "GET" || !c.res.ok) return;
  const code = c.req.path.match(/\/tickets\/([^/]+)/)?.[1];
  c.executionCtx.waitUntil(notifyTicketsChanged(c.env.LIVE, code && decodeURIComponent(code)));
});
