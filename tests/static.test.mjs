import test from "node:test";
import assert from "node:assert/strict";
import { serveFrontend } from "../dist/http/static.js";

test("frontend index and generated assets are served with correct MIME types", async () => {
  const response = await serveFrontend("/", "GET");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  const html = await response.text();
  const scripts = [...html.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)].map(match => match[1]);
  assert.ok(scripts.some(path => path.endsWith(".js")));
  assert.ok(scripts.some(path => path.endsWith(".css")));
  for (const path of scripts) {
    const asset = await serveFrontend(path, "GET");
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("content-type"), path.endsWith(".js") ? /javascript/ : /css/);
  }
  const head = await serveFrontend("/", "HEAD");
  assert.equal(head.status, 200); assert.equal(await head.text(), "");
});

test("static handler never exposes project files or intercepts API paths", async () => {
  assert.equal(await serveFrontend("/api/v1/terms", "GET"), null);
  assert.equal(await serveFrontend("/package.json", "GET"), null);
  assert.equal((await serveFrontend("/assets/../server.js", "GET")).status, 404);
  assert.equal((await serveFrontend("/assets/missing.js", "GET")).status, 404);
  assert.equal((await serveFrontend("/", "POST")).status, 405);
});
