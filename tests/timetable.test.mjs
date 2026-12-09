import test from "node:test";
import assert from "node:assert/strict";
import { createTimetableApi, createMemoryStorage, STORAGE_KEY, TimetableError, calculateSchedule, resolveWorkdayLink } from "../dist/services/index.js";
import { sampleCatalog } from "../dist/data/sample-catalog.js";

function setup(overrides = {}) {
  const storage = createMemoryStorage();
  const catalog = structuredClone(sampleCatalog);
  catalog.terms.push({ ...catalog.terms[0], id: "other_term" });
  catalog.sections.push({ ...catalog.sections[0], id: "other_section", termId: "other_term" });
  const api = createTimetableApi({ catalog, storage, ...overrides });
  return { api, storage, catalog };
}
const hasCode = code => error => error instanceof TimetableError && error.code === code;
const create = api => api.createSchedule({ name: " Plan A ", termId: "term_demo" }).then(result => result.data);

test("catalog search, filtering, deterministic pagination and detached results", async () => {
  const { api } = setup();
  assert.equal((await api.listTerms({ campus: "UBC Vancouver", pageSize: 1 })).meta.total, 2);
  assert.equal((await api.listTerms({ campus: "missing" })).data.length, 0);
  const result = await api.listCourses({ termId: "term_demo", q: " cpsc 320 ", subject: "cPsC" });
  assert.equal(result.meta.total, 1);
  result.data[0].code = "modified";
  assert.equal((await api.getCourse("course_demo_320")).data.code, "CPSC 320");
  assert.equal((await api.listCourses({ termId: "other_term" })).meta.total, 1);
  assert.equal((await api.listCourses({ termId: "term_demo", page: 9 })).data.length, 0);
  assert.equal((await api.listSections("course_demo_320", { termId: "term_demo", component: "LAB" })).data[0].code, "L01");
  const detail = await api.getSection("sec_demo_101");
  assert.equal(detail.data.meetings.length, 3);
  detail.data.meetings[0].startTime = "01:00";
  assert.equal((await api.getSection("sec_demo_101")).data.meetings[0].startTime, "10:00");
  assert.equal((await api.getWorkdayLink("sec_demo_101")).data.mode, "HOME");
});

test("all schedule operations persist across service instances", async () => {
  const { api, storage, catalog } = setup();
  const initial = await create(api);
  assert.equal(initial.version, 1);
  assert.equal(initial.name, "Plan A");
  const renamed = (await api.updateSchedule(initial.id, { name: "Plan B", expectedVersion: 1 })).data;
  assert.equal(renamed.version, 2);
  let saved = (await api.addScheduleItem(initial.id, { sectionId: "sec_demo_101", expectedVersion: 2 })).data;
  assert.equal(saved.items[0].color, "#2563EB");
  const itemId = saved.items[0].id;
  saved = (await api.updateScheduleItem(initial.id, itemId, { sectionId: "sec_demo_102", color: "#16A34A", note: "afternoon", expectedVersion: 3 })).data;
  assert.equal(saved.version, 4);
  const reloaded = createTimetableApi({ catalog, storage });
  assert.deepEqual((await reloaded.getSchedule(initial.id)).data, saved);
  assert.equal((await reloaded.listSchedules({ termId: "term_demo" })).meta.total, 1);
  saved = (await reloaded.updateScheduleItem(initial.id, itemId, { note: "", expectedVersion: 4 })).data;
  assert.equal(saved.items[0].note, "");
  saved = (await api.deleteScheduleItem(initial.id, itemId, { expectedVersion: 5 })).data;
  assert.equal(saved.items.length, 0);
  assert.equal(saved.warnings.length, 0);
  await api.deleteSchedule(initial.id, { expectedVersion: 6 });
  assert.equal((await api.listSchedules()).meta.total, 0);
  await assert.rejects(api.getSchedule(initial.id), hasCode("SCHEDULE_NOT_FOUND"));
});

test("duplicate, cross-term, missing item and stale writes leave storage unchanged", async () => {
  const { api, storage } = setup();
  const s = await create(api);
  await api.addScheduleItem(s.id, { sectionId: "sec_demo_101", expectedVersion: 1 });
  const before = storage.getItem(STORAGE_KEY);
  await assert.rejects(api.addScheduleItem(s.id, { sectionId: "sec_demo_101", expectedVersion: 2 }), hasCode("SECTION_ALREADY_ADDED"));
  await assert.rejects(api.addScheduleItem(s.id, { sectionId: "other_section", expectedVersion: 2 }), hasCode("TERM_MISMATCH"));
  await assert.rejects(api.addScheduleItem(s.id, { sectionId: "missing", expectedVersion: 2 }), hasCode("SECTION_NOT_FOUND"));
  await assert.rejects(api.updateScheduleItem(s.id, "missing", { note: "x", expectedVersion: 2 }), hasCode("ITEM_NOT_FOUND"));
  await assert.rejects(api.deleteScheduleItem(s.id, "missing", { expectedVersion: 2 }), hasCode("ITEM_NOT_FOUND"));
  await assert.rejects(api.updateSchedule(s.id, { name: "old", expectedVersion: 1 }), error => hasCode("VERSION_CONFLICT")(error) && error.details.currentVersion === 2);
  await assert.rejects(api.deleteSchedule(s.id, { expectedVersion: 1 }), hasCode("VERSION_CONFLICT"));
  assert.equal(storage.getItem(STORAGE_KEY), before);
});

test("parallel writes based on one version: exactly one succeeds", async () => {
  const { api } = setup(); const s = await create(api);
  const results = await Promise.allSettled([
    api.updateSchedule(s.id, { name: "B", expectedVersion: 1 }),
    api.updateSchedule(s.id, { name: "C", expectedVersion: 1 }),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal((await api.getSchedule(s.id)).data.version, 2);
});

test("strict runtime validation rejects unknown fields, bad values and empty patches", async () => {
  const { api } = setup(); const s = await create(api);
  for (const request of [{ name: " ", termId: "term_demo" }, { name: "A", termId: "term_demo", ownerId: "x" }, null]) {
    await assert.rejects(api.createSchedule(request), hasCode("VALIDATION_ERROR"));
  }
  for (const request of [
    { sectionId: "sec_demo_101", color: "blue", expectedVersion: 1 },
    { sectionId: "sec_demo_101", note: null, expectedVersion: 1 },
    { sectionId: "sec_demo_101", note: "x".repeat(501), expectedVersion: 1 },
    { sectionId: "sec_demo_101", expectedVersion: 0 },
  ]) await assert.rejects(api.addScheduleItem(s.id, request), hasCode("VALIDATION_ERROR"));
  await assert.rejects(api.updateScheduleItem(s.id, "item", { expectedVersion: 1 }), hasCode("VALIDATION_ERROR"));
  await assert.rejects(api.listCourses({ termId: "term_demo", pageSize: 101 }), hasCode("BAD_REQUEST"));
  await assert.rejects(api.listCourses({ termId: "term_demo", q: "x".repeat(101) }), hasCode("BAD_REQUEST"));
  await assert.rejects(api.listSections("course_demo_320", { termId: "term_demo", component: "INVALID" }), hasCode("BAD_REQUEST"));
  await assert.rejects(api.listCourses({ termId: "missing" }), hasCode("TERM_NOT_FOUND"));
  await assert.rejects(api.getCourse("missing"), hasCode("COURSE_NOT_FOUND"));
  await assert.rejects(api.getSection("missing"), hasCode("SECTION_NOT_FOUND"));
});

test("conflicts are saved, TBA warns, replacing/removing sections recalculates", async () => {
  const { api } = setup(); const s = await create(api);
  await api.addScheduleItem(s.id, { sectionId: "sec_demo_101", expectedVersion: 1 });
  let saved = (await api.addScheduleItem(s.id, { sectionId: "sec_demo_stat", expectedVersion: 2 })).data;
  assert.equal(saved.conflicts.length, 3);
  assert.equal(saved.conflicts[0].overlapStartTime, "10:30");
  assert.equal(saved.conflicts[0].overlapEndTime, "11:00");
  saved = (await api.addScheduleItem(s.id, { sectionId: "sec_demo_tba", expectedVersion: 3 })).data;
  assert.ok(saved.warnings.some(w => w.code === "TIME_TBA"));
  saved = (await api.updateScheduleItem(s.id, saved.items[0].id, { sectionId: "sec_demo_102", expectedVersion: 4 })).data;
  assert.equal(saved.conflicts.length, 0);
});

function compareMeetings(change) {
  const base = { id: "m1", dayOfWeek: 1, startTime: "10:00", endTime: "11:00", startDate: "2026-11-02", endDate: "2026-11-09", excludedDates: [], location: null };
  const a = { ...sampleCatalog.sections[0], id: "a", meetings: [base] };
  const b = { ...a, id: "b", meetings: [{ ...base, id: "m2", ...change }] };
  return calculateSchedule([{ id: "i1", sectionId: "a" }, { id: "i2", sectionId: "b" }], new Map([["a", a], ["b", b]])).conflicts;
}
test("calendar conflict boundaries: touching, dates, weekdays and exclusions", () => {
  assert.equal(compareMeetings({ startTime: "11:00", endTime: "12:00" }).length, 0);
  assert.equal(compareMeetings({ dayOfWeek: 2 }).length, 0);
  assert.equal(compareMeetings({ startDate: "2026-11-10", endDate: "2026-11-17" }).length, 0);
  assert.equal(compareMeetings({ startDate: "2026-11-03", endDate: "2026-11-08" }).length, 0);
  assert.equal(compareMeetings({ excludedDates: ["2026-11-02", "2026-11-09"] }).length, 0);
  assert.deepEqual(compareMeetings({ excludedDates: ["2026-11-02"] })[0].dates, ["2026-11-09"]);
  assert.deepEqual(compareMeetings({})[0].dates, ["2026-11-02", "2026-11-09"]);
});

test("invalid catalog dates, time status and dangling references are rejected", () => {
  for (const mutate of [
    c => { c.sections[0].meetings[0].startDate = "2026-02-30"; },
    c => { c.sections[0].meetings[0].startTime = "25:00"; },
    c => { c.sections[0].meetings[0].endTime = "09:00"; },
    c => { c.sections[0].meetings[0].startDate = "2026-01-01"; },
    c => { c.sections[0].courseId = "missing"; },
    c => { c.sections[0].timeStatus = "TBA"; },
    c => { c.terms[0].timezone = "bad timezone"; },
  ]) {
    const catalog = structuredClone(sampleCatalog); mutate(catalog);
    assert.throws(() => createTimetableApi({ catalog, storage: createMemoryStorage() }), hasCode("CATALOG_UNAVAILABLE"));
  }
});

test("corrupt or incompatible storage is preserved, read/write failures are explicit", async () => {
  for (const raw of ["broken JSON", '{"schemaVersion":2,"schedules":[]}', '{"schemaVersion":1,"schedules":[{}]}']) {
    const { api, storage } = setup(); storage.setItem(STORAGE_KEY, raw);
    await assert.rejects(api.listSchedules(), hasCode("STORAGE_CORRUPTED"));
    await assert.rejects(create(api), hasCode("STORAGE_CORRUPTED"));
    assert.equal(storage.getItem(STORAGE_KEY), raw);
  }
  const { api, storage } = setup(); const s = await create(api);
  const state = JSON.parse(storage.getItem(STORAGE_KEY)); state.schedules[0].termId = "missing";
  storage.setItem(STORAGE_KEY, JSON.stringify(state));
  await assert.rejects(api.getSchedule(s.id), hasCode("STORAGE_CORRUPTED"));
  const unavailable = setup({ storage: { getItem() { throw new Error("blocked"); }, setItem() {} } });
  await assert.rejects(unavailable.api.listSchedules(), hasCode("STORAGE_UNAVAILABLE"));
  const original = createMemoryStorage();
  const writer = setup({ storage: { getItem: key => original.getItem(key), setItem() { throw new Error("quota"); } } });
  await assert.rejects(create(writer.api), hasCode("STORAGE_UNAVAILABLE"));
  assert.equal(original.getItem(STORAGE_KEY), null);
});

test("Workday only uses verified HTTPS links on the precise trusted host", () => {
  const base = { ...sampleCatalog.sections[0], workdayLinkStatus: "VERIFIED", workdayVerifiedAt: "2026-11-07T00:00:00Z" };
  const resolve = fields => resolveWorkdayLink({ ...base, ...fields }, sampleCatalog.courses[0], sampleCatalog.terms[0]);
  const safe = "https://myworkday.ubc.ca/example-section";
  assert.equal(resolve({ workdayUrl: safe }).url, safe); // Synthetic URL used only to test the resolver.
  assert.equal(resolve({ workdayUrl: safe }).mode, "SECTION");
  for (const workdayUrl of [null, "not a URL", "javascript:alert(1)", "http://myworkday.ubc.ca", "https://myworkday.ubc.ca.evil.example", "https://evil.example", "https://user:pass@myworkday.ubc.ca", "https://myworkday.ubc.ca:8443", "https://myworkday.ubc.ca/?token=secret", "https://myworkday.ubc.ca/#access_token=secret"]) {
    assert.equal(resolve({ workdayUrl }).mode, "HOME");
  }
  assert.equal(resolve({ workdayUrl: safe, workdayLinkStatus: "UNVERIFIED" }).mode, "HOME");
  assert.equal(resolve({ workdayUrl: safe, workdayVerifiedAt: null }).mode, "HOME");
});
