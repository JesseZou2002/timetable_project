import { createServer } from "node:http";
import { createHttpApp } from "./http/app.js";
import { sampleCatalog } from "./data/sample-catalog.js";
import { serveFrontend } from "./http/static.js";

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be an integer between 1 and 65535");
const origin = process.env.APP_ORIGIN ?? `http://127.0.0.1:${port}`;
const app = createHttpApp({ catalog: sampleCatalog, origin });

const server = createServer(async (incoming, outgoing) => {
  try {
    const frontend = await serveFrontend(new URL(incoming.url ?? "/", origin).pathname, incoming.method ?? "GET");
    if (frontend) {
      outgoing.writeHead(frontend.status, Object.fromEntries(frontend.headers));
      outgoing.end(Buffer.from(await frontend.arrayBuffer()));
      return;
    }

    const chunks: Buffer[] = []; let length = 0;
    for await (const chunk of incoming) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      length += bytes.length;
      if (length > 64 * 1024) {
        outgoing.writeHead(413, { "Content-Type": "application/json", "Connection": "close" });
        outgoing.end(JSON.stringify({ error: { code: "BAD_REQUEST", message: "请求体不能超过 64 KiB。", details: {} } }));
        return;
      }
      chunks.push(bytes);
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(incoming.headers)) {
      if (Array.isArray(value)) for (const entry of value) headers.append(key, entry);
      else if (value !== undefined) headers.set(key, value);
    }
    const method = incoming.method ?? "GET";
    const request = new Request(new URL(incoming.url ?? "/", origin), {
      method, headers,
      ...(["GET", "HEAD"].includes(method) || length === 0 ? {} : { body: Buffer.concat(chunks) }),
    });
    const response = await app(request);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing.writeHead(500, { "Content-Type": "application/json" });
    outgoing.end(JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "服务器处理请求失败。", details: {} } }));
  }
});

// Local development only. Configure a production deployment and durable storage separately.
server.listen(port, "127.0.0.1", () => {
  console.log(`Timetable calendar: http://127.0.0.1:${port}/`);
  console.log(`Timetable API listening at http://127.0.0.1:${port}/api/v1`);
  console.log("Using fictional sample courses and temporary, session-isolated memory storage.");
});
