import test from "node:test";
import assert from "node:assert/strict";
import { createHttpApp } from "../dist/http/app.js";
import { sampleCatalog } from "../dist/data/sample-catalog.js";

const origin = "http://127.0.0.1:3000";
function harness(options = {}) {
  const app = createHttpApp({ catalog: sampleCatalog, origin, ...options });
  async function call(path, method = "GET", data, cookie, extraHeaders = {}) {
    return app(new Request(`${origin}/api/v1${path}`, {
      method,
      headers: { ...(method !== "GET" ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(data === undefined ? {} : { "Content-Type": "application/json" }), ...extraHeaders },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }));
  }
  const session = async () => (await call("/sessions", "POST")).headers.get("set-cookie").split(";")[0];
  return { app, call, session };
}

test("HTTP end-to-end: all 14 endpoints, statuses, Location, empty 204", async () => {
  const { call, session } = harness();
  for (const path of ["/terms", "/courses?termId=term_demo&q=CPSC", "/courses/course_demo_320", "/courses/course_demo_320/sections?termId=term_demo", "/sections/sec_demo_101", "/sections/sec_demo_101/workday-link"]) {
    const response = await call(path); assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), /application\/json/);
  }
  const cookie = await session();
  let response = await call("/schedules", "POST", { name: "A", termId: "term_demo" }, cookie);
  assert.equal(response.status, 201);
  let schedule = (await response.json()).data;
  assert.equal(response.headers.get("location"), `/api/v1/schedules/${schedule.id}`);
  const path = `/schedules/${schedule.id}`;
  assert.equal((await call("/schedules", "GET", undefined, cookie)).status, 200);
  assert.equal((await call(path, "GET", undefined, cookie)).status, 200);
  response = await call(path, "PATCH", { name: "B", expectedVersion: 1 }, cookie);
  assert.equal(response.status, 200);
  response = await call(`${path}/items`, "POST", { sectionId: "sec_demo_101", expectedVersion: 2 }, cookie);
  assert.equal(response.status, 200); schedule = (await response.json()).data;
  const item = `${path}/items/${schedule.items[0].id}`;
  response = await call(item, "PATCH", { note: "x", expectedVersion: 3 }, cookie);
  assert.equal(response.status, 200);
  response = await call(`${item}?expectedVersion=4`, "DELETE", undefined, cookie);
  assert.equal(response.status, 200); assert.equal((await response.json()).data.items.length, 0);
  response = await call(`${path}?expectedVersion=5`, "DELETE", undefined, cookie);
  assert.equal(response.status, 204); assert.equal(await response.text(), "");
});

test("HTTP sessions: HttpOnly cookie, ownership isolation, expiry, Origin checks", async () => {
  let timestamp = Date.now();
  const { call, session } = harness({ now: () => timestamp });
  const created = await call("/sessions", "POST");
  const setCookie = created.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly; SameSite=Lax/);
  assert.match(setCookie, /; Max-Age=2592000$/);
  assert.equal((await created.json()).data.expiresAt, new Date(timestamp + 30 * 24 * 60 * 60 * 1000).toISOString());
  const owner = setCookie.split(";")[0]; const stranger = await session();
  assert.equal((await call("/schedules")).status, 401);
  assert.equal((await call("/schedules", "GET", undefined, "timetable_session=forged")).status, 401);
  const s = (await (await call("/schedules", "POST", { name: "private", termId: "term_demo" }, owner)).json()).data;
  assert.equal((await call(`/schedules/${s.id}`, "GET", undefined, stranger)).status, 404);
  assert.equal((await call(`/schedules/${s.id}`, "PATCH", { name: "stolen", expectedVersion: 1 }, stranger)).status, 404);
  assert.equal((await call(`/schedules/${s.id}?expectedVersion=1`, "DELETE", undefined, stranger)).status, 404);
  assert.equal((await (await call("/schedules", "GET", undefined, stranger)).json()).meta.total, 0);
  assert.equal((await call("/sessions", "POST", undefined, undefined, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await call(`/schedules/${s.id}`, "PATCH", { name: "x", expectedVersion: 1 }, owner, { Origin: "null" })).status, 403);
  timestamp += 30 * 24 * 60 * 60 * 1000;
  assert.equal((await call("/schedules", "GET", undefined, owner)).status, 401);
  const httpsApp = createHttpApp({ catalog: sampleCatalog, origin: "https://planner.example" });
  const secure = await httpsApp(new Request("https://planner.example/api/v1/sessions", { method: "POST", headers: { Origin: "https://planner.example" } }));
  assert.match(secure.headers.get("set-cookie"), /; Secure$/);
});

test("HTTP validation: malformed JSON, bad queries, methods, bodies and stale updates", async () => {
  const { app, call, session } = harness(); const cookie = await session();
  for (const path of ["/courses", "/courses?termId=term_demo&page=0", "/courses?termId=term_demo&page=1.5", "/terms?page=1&page=2", "/terms?unexpected=1"]) {
    assert.equal((await call(path)).status, 400, path);
  }
  const malformed = await app(new Request(`${origin}/api/v1/schedules`, { method: "POST", headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" }, body: "{" }));
  assert.equal(malformed.status, 400);
  const wrongContent = await app(new Request(`${origin}/api/v1/schedules`, { method: "POST", headers: { Origin: origin, Cookie: cookie }, body: "{}" }));
  assert.equal(wrongContent.status, 400);
  const unknown = await call("/schedules", "POST", { name: "A", termId: "term_demo", ownerId: "x" }, cookie);
  assert.equal(unknown.status, 422);
  assert.equal((await call("/terms", "POST", {}, cookie)).status, 405);
  assert.equal((await call("/unknown")).status, 404);
  const s = (await (await call("/schedules", "POST", { name: "A", termId: "term_demo" }, cookie)).json()).data;
  const stale = await call(`/schedules/${s.id}`, "PATCH", { name: "B", expectedVersion: 9 }, cookie);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.details.currentVersion, 1);
  const tooLarge = await call("/schedules", "POST", { note: "a".repeat(70000) }, cookie);
  assert.equal(tooLarge.status, 400);
});

test("CWL status stays anonymous without verified SSO, even with a session or forged username", async () => {
  const { call, session } = harness();
  const cookie = await session();
  for (const suppliedCookie of [undefined, cookie, `${cookie}; cwlUsername=pretend_user; authenticated=true`]) {
    const response = await call("/auth/status", "GET", undefined, suppliedCookie);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual((await response.json()).data, {
      authenticated: false, user: null, cwlLoginAvailable: false,
      workdayLoginUrl: "https://myworkday.ubc.ca",
    });
  }
  assert.equal((await call("/auth/status?cwlUsername=pretend_user")).status, 400);
  assert.equal((await call("/auth/status", "POST", { cwlUsername: "pretend_user" }, cookie)).status, 405);
});
