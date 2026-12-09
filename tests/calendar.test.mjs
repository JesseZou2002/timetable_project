import test from "node:test";
import assert from "node:assert/strict";
import { addDays, dayEvents, monday } from "../web/calendar.ts";
import { sampleCatalog } from "../dist/data/sample-catalog.js";

const courses = new Map(sampleCatalog.courses.map(c => [c.id, c]));
const sections = new Map(sampleCatalog.sections.map(s => [s.id, s]));
const schedule = (...ids) => ({ items: ids.map((sectionId, i) => ({ id: `item_${i}`, sectionId, color: "#437562", note: "" })) });

test("calendar renders only actual occurrences in range, excluding holidays and unknown times", () => {
  const plan = schedule("sec_demo_101", "sec_demo_tba");
  assert.equal(dayEvents("2026-11-02", plan, sections, courses).length, 1);
  assert.equal(dayEvents("2026-11-03", plan, sections, courses).length, 0);
  assert.equal(dayEvents("2026-12-07", plan, sections, courses).length, 0);
  const modified = structuredClone(sampleCatalog.sections[0]);
  modified.meetings[0].excludedDates.push("2026-11-02");
  const excluded = new Map(sections); excluded.set(modified.id, modified);
  assert.equal(dayEvents("2026-11-02", plan, excluded, courses).length, 0);
});

test("overlapping calendar cards occupy separate columns; touching classes reuse a column", () => {
  const overlap = dayEvents("2026-11-02", schedule("sec_demo_101", "sec_demo_stat"), sections, courses);
  assert.deepEqual(overlap.map(e => [e.lane, e.lanes]), [[0, 2], [1, 2]]);
  const touching = dayEvents("2026-11-02", schedule("sec_demo_102", "sec_demo_lab"), sections, courses);
  assert.deepEqual(touching.map(e => [e.lane, e.lanes]), [[0, 1], [0, 1]]);
});

test("week navigation respects calendar boundaries", () => {
  assert.equal(monday("2026-11-08"), "2026-11-02");
  assert.equal(addDays("2026-12-28", 7), "2027-01-04");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
});
