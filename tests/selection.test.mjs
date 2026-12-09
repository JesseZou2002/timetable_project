import test from "node:test";
import assert from "node:assert/strict";
import { toggleSection } from "../web/selection.ts";
import { createTimetableApi, createMemoryStorage } from "../dist/services/index.js";
import { sampleCatalog } from "../dist/data/sample-catalog.js";

async function setup() {
  const catalog = structuredClone(sampleCatalog);
  catalog.sections.push({ ...catalog.sections[0], id: "sec_demo_103", code: "103" });
  const sections = new Map(catalog.sections.map(section => [section.id, section]));
  const service = createTimetableApi({ catalog, storage: createMemoryStorage() });
  const api = {
    add: (schedule, sectionId, color) => service.addScheduleItem(schedule.id, { sectionId, color, expectedVersion: schedule.version }),
    remove: (schedule, itemId) => service.deleteScheduleItem(schedule.id, itemId, { expectedVersion: schedule.version }),
    replace: (schedule, itemId, sectionId) => service.updateScheduleItem(schedule.id, itemId, { sectionId, expectedVersion: schedule.version }),
  };
  const { data: schedule } = await service.createSchedule({ name: "Plan A", termId: "term_demo" });
  const toggle = (schedule, id) => toggleSection(api, schedule, sections.get(id), sections, "#437562");
  return { service, api, sections, schedule, toggle };
}

test("toggling an added Section off removes the saved item and its calendar meetings", async () => {
  const { service, schedule, toggle } = await setup();
  const selected = (await toggle(schedule, "sec_demo_101")).data;
  assert.equal(selected.items.length, 1);
  const removed = (await toggle(selected, "sec_demo_101")).data;
  assert.equal(removed.items.length, 0);
  assert.deepEqual(removed.conflicts, []);
  assert.deepEqual((await service.getSchedule(schedule.id)).data.items, []);
});

test("choosing a different Lecture replaces it, preserves Lab and other courses, and keeps notes", async () => {
  const { service, schedule, toggle } = await setup();
  let current = (await toggle(schedule, "sec_demo_101")).data;
  const lectureId = current.items[0].id;
  current = (await service.updateScheduleItem(current.id, lectureId, { note: "My lecture", color: "#677BB0", expectedVersion: current.version })).data;
  current = (await toggle(current, "sec_demo_lab")).data;
  current = (await toggle(current, "sec_demo_stat")).data;
  current = (await toggle(current, "sec_demo_102")).data;
  assert.deepEqual(current.items.map(item => item.sectionId), ["sec_demo_102", "sec_demo_lab", "sec_demo_stat"]);
  assert.equal(current.items[0].id, lectureId);
  assert.equal(current.items[0].note, "My lecture");
  assert.equal(current.items[0].color, "#677BB0");
});

test("selecting a new Section cleans up multiple alternatives in older plans using current versions", async () => {
  const { service, schedule, toggle } = await setup();
  let current = (await service.addScheduleItem(schedule.id, { sectionId: "sec_demo_101", expectedVersion: 1 })).data;
  current = (await service.addScheduleItem(schedule.id, { sectionId: "sec_demo_102", expectedVersion: 2 })).data;
  current = (await toggle(current, "sec_demo_103")).data;
  assert.deepEqual(current.items.map(item => item.sectionId), ["sec_demo_103"]);
  assert.equal(current.version, 5);
});

test("failed replacement leaves the previous selection stored", async () => {
  const { service, api, sections, schedule, toggle } = await setup();
  const selected = (await toggle(schedule, "sec_demo_101")).data;
  await assert.rejects(toggleSection({ ...api, replace: async () => { throw new Error("Network failure"); } }, selected, sections.get("sec_demo_102"), sections, "#437562"), /Network failure/);
  assert.deepEqual((await service.getSchedule(schedule.id)).data.items.map(item => item.sectionId), ["sec_demo_101"]);
});
