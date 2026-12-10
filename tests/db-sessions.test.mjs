import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { sampleCatalog } from "../dist/data/sample-catalog.js";
import { createPostgresSessionStore } from "../dist/db/index.js";
import { createHttpApp } from "../dist/http/app.js";

function fakeDb() {
  let state = { sessions: new Map(), schedules: new Map(), items: new Map() };
  const statements = [];
  let failNext;

  function deleteSchedule(data, id) {
    data.schedules.delete(id);
    for (const [itemId, item] of data.items) if (item.scheduleId === id) data.items.delete(itemId);
  }

  function query(data, sql, [a, b, c, d, e] = []) {
    const { sessions, schedules, items } = data;
    if (sql === "SELECT expires_at FROM anonymous_sessions WHERE token_hash = $1 AND expires_at > $2") {
      const session = sessions.get(a);
      return session?.expiresAt > b ? [{ expires_at: new Date(session.expiresAt) }] : [];
    }
    if (sql === "INSERT INTO anonymous_sessions (token_hash, created_at, expires_at) VALUES ($1, $2, $3)") {
      assert.match(a, /^[0-9a-f]{64}$/);
      assert.equal(sessions.has(a), false);
      sessions.set(a, { createdAt: b, expiresAt: c });
      return [];
    }
    if (sql === "DELETE FROM anonymous_sessions WHERE expires_at <= $1") {
      for (const [hash, session] of sessions) {
        if (session.expiresAt > a) continue;
        sessions.delete(hash);
        for (const [id, schedule] of schedules) if (schedule.tokenHash === hash) deleteSchedule(data, id);
      }
      return [];
    }
    if (sql.startsWith("SELECT s.id,")) {
      assert.match(sql, /ORDER BY i\.position, i\.id/);
      const filter = sql.match(/FROM schedules s WHERE s\.session_token_hash = \$1( AND s\.(id|term_id) = \$2)?$/);
      assert.ok(filter, sql);
      return [...schedules.values()]
        .filter(schedule => schedule.tokenHash === a)
        .filter(schedule => !filter[2] || (filter[2] === "id" ? schedule.id : schedule.termId) === b)
        .map(({ tokenHash, ...schedule }) => ({
          ...schedule,
          items: [...items.values()].filter(item => item.scheduleId === schedule.id)
            .sort((left, right) => left.position - right.position)
            .map(({ position, scheduleId, ...item }) => item),
        }));
    }
    if (sql === "SELECT id FROM schedules WHERE session_token_hash = $1 AND id = $2 FOR UPDATE") {
      return schedules.get(b)?.tokenHash === a ? [{ id: b }] : [];
    }
    if (sql === "INSERT INTO schedules (id, session_token_hash, name, term_id, version, created_at, updated_at) VALUES ($1, $2, $3, $4, 1, $5, $5)") {
      assert.ok(sessions.has(b));
      assert.equal(schedules.has(a), false);
      schedules.set(a, { id: a, tokenHash: b, name: c, termId: d, version: 1, createdAt: e, updatedAt: e });
      return [];
    }
    if (sql === "UPDATE schedules SET name = $3, version = $4, updated_at = $5 WHERE session_token_hash = $1 AND id = $2") {
      const schedule = schedules.get(b);
      assert.equal(schedule.tokenHash, a);
      Object.assign(schedule, { name: c, version: d, updatedAt: e });
      return [];
    }
    if (sql === "DELETE FROM schedules WHERE session_token_hash = $1 AND id = $2") {
      assert.equal(schedules.get(b)?.tokenHash, a);
      deleteSchedule(data, b);
      return [];
    }
    if (sql.startsWith("INSERT INTO schedule_items ")) {
      assert.match(sql, /COALESCE\(MAX\(position\), -1\) \+ 1 FROM schedule_items WHERE schedule_id = \$2$/);
      assert.ok(schedules.has(b));
      assert.equal(items.has(a), false);
      const siblings = [...items.values()].filter(item => item.scheduleId === b);
      assert.ok(siblings.every(item => item.sectionId !== c));
      const position = Math.max(-1, ...siblings.map(item => item.position)) + 1;
      items.set(a, { id: a, scheduleId: b, sectionId: c, color: d, note: e, position });
      return [];
    }
    if (sql === "UPDATE schedule_items SET section_id = $3, color = $4, note = $5 WHERE schedule_id = $1 AND id = $2") {
      assert.equal(items.get(b)?.scheduleId, a);
      assert.ok([...items.values()].every(item => item.id === b || item.scheduleId !== a || item.sectionId !== c));
      Object.assign(items.get(b), { sectionId: c, color: d, note: e });
      return [];
    }
    if (sql === "DELETE FROM schedule_items WHERE schedule_id = $1 AND id = $2") {
      assert.equal(items.get(b)?.scheduleId, a);
      items.delete(b);
      return [];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }

  return {
    get state() { return state; },
    statements,
    failOnce(prefix) { failNext = prefix; },
    async connect() {
      let transaction;
      return {
        async query(statement, values) {
          const sql = statement.trim().replace(/\s+/g, " ");
          statements.push({ sql, values });
          if (failNext && sql.startsWith(failNext)) {
            failNext = undefined;
            throw new Error("simulated database failure");
          }
          if (sql === "BEGIN") {
            assert.equal(transaction, undefined);
            transaction = structuredClone(state);
          } else if (sql === "COMMIT") {
            assert.ok(transaction);
            state = transaction;
            transaction = undefined;
          } else if (sql === "ROLLBACK") {
            transaction = undefined;
          } else {
            if (/^(INSERT INTO schedule|UPDATE schedule|DELETE FROM schedule)|FOR UPDATE$/.test(sql)) {
              assert.ok(transaction, "Schedule writes and locks require a transaction");
            }
            return { rows: query(transaction ?? state, sql, values) };
          }
          return { rows: [] };
        },
        release() { assert.equal(transaction, undefined); },
      };
    },
  };
}

const origin = "http://127.0.0.1:3000";
const thirtyDays = 30 * 24 * 60 * 60 * 1000;

function harness(db = fakeDb()) {
  let nowMs = Date.parse("2026-10-01T12:00:00.000Z");
  let id = 0;
  function start(catalog = sampleCatalog, options = {}) {
    const store = createPostgresSessionStore(db, catalog, {
      now: () => new Date(nowMs).toISOString(), newId: () => `id-${++id}`,
    });
    const app = createHttpApp({ catalog, origin, sessionStore: store, now: () => nowMs, ...options });
    async function call(path, { method = "GET", cookie, body, status = 200 } = {}) {
      const response = await app(new Request(`${origin}/api/v1${path}`, {
        method,
        headers: {
          Origin: origin,
          ...(cookie ? { Cookie: cookie } : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }));
      const json = response.status === 204 ? await response.text() : await response.json();
      assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(json)}`);
      return { ...json, setCookie: response.headers.get("set-cookie") };
    }
    async function session() {
      const created = await call("/sessions", { method: "POST", status: 201 });
      return created.setCookie.split(";")[0];
    }
    return { store, call, session };
  }
  return { db, start, advance: ms => { nowMs += ms; }, now: () => nowMs };
}

async function createSchedule(app, cookie, name = "My schedule") {
  return (await app.call("/schedules", { method: "POST", cookie, body: { name, termId: "term_demo" }, status: 201 })).data;
}

async function addItem(app, cookie, schedule, sectionId) {
  return (await app.call(`/schedules/${schedule.id}/items`, {
    method: "POST", cookie, body: { sectionId, expectedVersion: schedule.version },
  })).data;
}

test("PostgreSQL sessions store only hashes, expire after 30 days, and prune with cascades", async () => {
  const { db, start, advance, now } = harness();
  const app = start();
  const created = await app.call("/sessions", { method: "POST", status: 201 });
  const expiresAt = now() + thirtyDays;
  assert.equal(created.data.expiresAt, new Date(expiresAt).toISOString());
  assert.match(created.setCookie, /; Max-Age=2592000$/);
  const cookie = created.setCookie.split(";")[0];
  const token = cookie.slice("timetable_session=".length);
  const hash = createHash("sha256").update(token).digest("hex");
  assert.deepEqual([...db.state.sessions], [[hash, { createdAt: new Date(now()).toISOString(), expiresAt: created.data.expiresAt }]]);
  assert.equal((await app.call("/sessions", { method: "POST", cookie })).setCookie, null);
  const schedule = await createSchedule(app, cookie);
  await addItem(app, cookie, schedule, "sec_demo_101");
  assert.ok(!JSON.stringify(db.statements).includes(token));
  advance(thirtyDays - 1);
  assert.equal((await app.store.get(token, now())).expiresAt, expiresAt);
  const survivor = await app.session();
  advance(1);
  assert.equal(await app.store.get(token, now()), undefined);
  await app.store.pruneExpired(now());
  assert.equal(db.state.sessions.has(hash), false);
  assert.equal(db.state.sessions.size, 1);
  assert.equal(db.state.schedules.size, 0);
  assert.equal(db.state.items.size, 0);
  assert.equal((await app.call("/schedules", { cookie, status: 401 })).error.code, "SESSION_REQUIRED");
  assert.equal((await app.call("/schedules", { cookie: survivor })).meta.total, 0);
});

test("PostgreSQL session lifetime can be overridden", async () => {
  const { start, now, advance } = harness();
  const app = start(sampleCatalog, { sessionTtlSeconds: 90 });
  const created = await app.call("/sessions", { method: "POST", status: 201 });
  assert.match(created.setCookie, /; Max-Age=90$/);
  assert.equal(Date.parse(created.data.expiresAt), now() + 90_000);
  advance(90_000);
  await app.call("/schedules", { cookie: created.setCookie.split(";")[0], status: 401 });
});

test("PostgreSQL schedules support CRUD, derived conflicts and warnings, isolation, and restart persistence", async () => {
  const { start, advance, now, db } = harness();
  const app1 = start();
  const owner = await app1.session();
  const stranger = await app1.session();
  let schedule = await createSchedule(app1, owner);
  assert.equal(schedule.version, 1);
  const another = await createSchedule(app1, owner, "Another");
  const path = `/schedules/${schedule.id}`;
  assert.deepEqual((await app1.call(path, { cookie: owner })).data, schedule);
  const page = await app1.call("/schedules?termId=term_demo&page=2&pageSize=1", { cookie: owner });
  assert.deepEqual(page.data, [another]);
  assert.deepEqual(page.meta, { page: 2, pageSize: 1, total: 2 });
  assert.equal((await app1.call("/schedules", { cookie: stranger })).meta.total, 0);
  for (const [target, method, body] of [
    [path, "GET"], [path, "PATCH", { name: "Steal", expectedVersion: 1 }], [`${path}?expectedVersion=1`, "DELETE"],
    [`${path}/items`, "POST", { sectionId: "sec_demo_101", expectedVersion: 1 }],
  ]) {
    assert.equal((await app1.call(target, { method, body, cookie: stranger, status: 404 })).error.code, "SCHEDULE_NOT_FOUND");
  }

  advance(1000);
  schedule = (await app1.call(path, { method: "PATCH", cookie: owner, body: { name: "Renamed", expectedVersion: 1 } })).data;
  assert.equal(schedule.name, "Renamed");
  assert.equal(schedule.version, 2);
  assert.equal(schedule.updatedAt, new Date(now()).toISOString());
  schedule = await addItem(app1, owner, schedule, "sec_demo_101");
  schedule = await addItem(app1, owner, schedule, "sec_demo_stat");
  schedule = await addItem(app1, owner, schedule, "sec_demo_tba");
  assert.deepEqual(schedule.items.map(item => item.sectionId), ["sec_demo_101", "sec_demo_stat", "sec_demo_tba"]);
  assert.equal(schedule.items[0].color, "#2563EB");
  assert.equal(schedule.conflicts.length, 3);
  for (const conflict of schedule.conflicts) {
    assert.deepEqual(conflict.itemIds, schedule.items.slice(0, 2).map(item => item.id));
    assert.equal(conflict.overlapStartTime, "10:30");
    assert.equal(conflict.overlapEndTime, "11:00");
  }
  assert.deepEqual(schedule.warnings.find(warning => warning.code === "TIME_TBA").sectionIds, ["sec_demo_tba"]);

  const app2 = start();
  const resumed = await app2.call("/sessions", { method: "POST", cookie: owner });
  assert.equal(resumed.setCookie, null);
  assert.deepEqual((await app2.call(path, { cookie: owner })).data, schedule);
  const secondItemPath = `${path}/items/${schedule.items[1].id}`;
  schedule = (await app2.call(secondItemPath, { method: "PATCH", cookie: owner, body: {
    sectionId: "sec_demo_102", color: "#FF0000", note: "replacement", expectedVersion: 5,
  } })).data;
  assert.equal(schedule.version, 6);
  assert.deepEqual(schedule.items[1], {
    id: secondItemPath.split("/").at(-1), sectionId: "sec_demo_102", color: "#FF0000", note: "replacement",
  });
  assert.deepEqual(schedule.conflicts, []);
  schedule = (await app2.call(`${path}/items/${schedule.items[2].id}?expectedVersion=6`, { method: "DELETE", cookie: owner })).data;
  assert.equal(schedule.version, 7);
  assert.equal(schedule.items.length, 2);
  assert.ok(schedule.warnings.every(warning => warning.code !== "TIME_TBA"));
  await app2.call(`${path}?expectedVersion=7`, { method: "DELETE", cookie: owner, status: 204 });
  await app2.call(path, { cookie: owner, status: 404 });
  assert.equal(db.state.items.size, 0);
});

test("PostgreSQL schedule errors preserve validation, ownership, optimistic locking and rollback", async () => {
  const { db, start } = harness();
  const app = start({
    ...sampleCatalog,
    terms: [...sampleCatalog.terms, { ...sampleCatalog.terms[0], id: "other-term" }],
    sections: [
      ...sampleCatalog.sections,
      { ...sampleCatalog.sections[0], id: "other-term-section", termId: "other-term" },
    ],
  });
  const cookie = await app.session();
  const schedule = await addItem(app, cookie, await createSchedule(app, cookie), "sec_demo_101");
  const path = `/schedules/${schedule.id}`;
  const code = async (url, options) => (await app.call(url, { cookie, ...options })).error.code;
  assert.equal(await code("/schedules?termId=missing", { status: 404 }), "TERM_NOT_FOUND");
  assert.equal(await code("/schedules?pageSize=0", { status: 400 }), "BAD_REQUEST");
  assert.equal(await code("/schedules", { method: "POST", body: { name: "x", termId: "missing" }, status: 404 }), "TERM_NOT_FOUND");
  assert.equal(await code(`${path}/items`, { method: "POST", body: { sectionId: "missing", expectedVersion: 2 }, status: 404 }), "SECTION_NOT_FOUND");
  assert.equal(await code(`${path}/items`, { method: "POST", body: { sectionId: "other-term-section", expectedVersion: 2 }, status: 422 }), "TERM_MISMATCH");
  assert.equal(await code(`${path}/items`, { method: "POST", body: { sectionId: "sec_demo_101", expectedVersion: 2 }, status: 409 }), "DUPLICATE_SECTION");
  assert.equal(await code(`${path}/items/missing?expectedVersion=2`, { method: "DELETE", status: 404 }), "SCHEDULE_ITEM_NOT_FOUND");
  const stale = await app.call(path, { method: "PATCH", cookie, body: { name: "Stale", expectedVersion: 1 }, status: 409 });
  assert.equal(stale.error.code, "VERSION_CONFLICT");
  assert.equal(stale.error.details.currentVersion, 2);
  assert.equal(await code(`${path}?expectedVersion=1`, { method: "DELETE", status: 409 }), "VERSION_CONFLICT");
  const before = structuredClone(db.state);
  db.failOnce("UPDATE schedules SET");
  assert.equal(await code(`${path}/items`, { method: "POST", body: { sectionId: "sec_demo_stat", expectedVersion: 2 }, status: 500 }), "STORAGE_UNAVAILABLE");
  assert.equal(db.statements.at(-1).sql, "ROLLBACK");
  assert.deepEqual(db.state, before);
  assert.deepEqual((await app.call(path, { cookie })).data, schedule);
});

test("PostgreSQL schedules survive catalog replacement and report missing references", async () => {
  const { db, start } = harness();
  const app = start();
  const cookie = await app.session();
  const schedule = await addItem(app, cookie, await createSchedule(app, cookie), "sec_demo_101");
  const path = `/schedules/${schedule.id}`;
  const narrower = start({
    ...sampleCatalog, sections: sampleCatalog.sections.filter(section => section.id !== "sec_demo_101"),
  });
  const response = await narrower.call(path, { cookie, status: 500 });
  assert.equal(response.error.code, "STORAGE_CORRUPTED");
  assert.equal(db.state.items.size, 1);
  assert.deepEqual((await start().call(path, { cookie })).data, schedule);
});
