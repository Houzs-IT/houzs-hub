import net from "node:net";

// Below the ranges Linux (32768 up) and macOS (49152 up) hand out for outgoing connections, so a test's own database calls never take a port another test is about to use.
const LOWEST = 20_000;
const HOW_MANY = 12_000;

const isFree = (port) =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });

export async function findFreePort() {
  for (;;) {
    const port = LOWEST + Math.floor(Math.random() * HOW_MANY);
    if (await isFree(port)) return port;
  }
}
