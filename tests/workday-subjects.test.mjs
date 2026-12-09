import test from "node:test";
import assert from "node:assert/strict";
import { collectSubjects, discoverSubjects } from "../scripts/workday/subjects.mjs";
import { readResults } from "../scripts/workday/dom.mjs";

const rows = (start, end) => Array.from({ length: end - start }, (_, i) => ({ reference: `section-${start + i}` }));
const options = { limit: Infinity };

test("the Workday empty facet result is recognized as zero rather than an unknown count", () => {
  assert.deepEqual(readResults({ innerText: "Search Results\n0 item(s)\nTip: try entering a different search term.", querySelectorAll: () => [] }), { total: 0, rows: [] });
});

test("subject partitions can merge more than 2000 sections and deduplicate overlaps", async () => {
  const result = await collectSubjects(["A", "B", "C"], 7604, options, async label => {
    const data = label === "A" ? rows(0, 1000) : label === "B" ? rows(900, 5000) : rows(5000, 7604);
    return { rows: data, expectedTotal: data.length, reason: "complete" };
  });
  assert.equal(result.reason, "complete");
  assert.equal(result.rows.length, 7604);
  assert.equal(result.partitions.length, 3);
});

test("missing subjects and stalled groups remain incomplete, even when union count matches", async () => {
  const missing = await collectSubjects(["A"], 3, options, async () => ({ rows: rows(0, 2), expectedTotal: 2, reason: "complete" }));
  assert.equal(missing.reason, "subject-count-mismatch");
  const stalled = await collectSubjects(["A", "B"], 2, options, async () => ({ rows: rows(0, 2), expectedTotal: 2, reason: "no-new-results" }));
  assert.equal(stalled.reason, "subject-incomplete");
  assert.equal(stalled.partitions.length, 1);
});

test("zero-offering subjects are valid and checkpoints retain preceding groups", async () => {
  const saved = [];
  const result = await collectSubjects(["Empty", "A", "B"], 3, options, async (label, checkpoint) => {
    const data = label === "Empty" ? [] : label === "A" ? rows(0, 2) : rows(2, 3);
    await checkpoint(data);
    return { rows: data, expectedTotal: data.length, reason: "complete" };
  }, async data => saved.push(data.length));
  assert.equal(result.reason, "complete");
  assert.ok(saved.includes(2));
  assert.equal(saved.at(-1), 3);
});

test("discovery follows virtualized options and preserves distinct subjects with duplicate labels", async () => {
  let offset = 0;
  const input = { fill: async () => {}, dispatchEvent: async () => {} };
  const menu = {
    getByRole: () => ({ first: () => ({ waitFor: async () => {} }) }),
    evaluate: async (fn, next) => {
      if (fn.name === "readSubjectOptions") return [
        { id: `option-${offset + 1}`, label: `Subject ${offset < 2 ? 1 : 3}`, position: offset + 1, total: 3, bottom: (offset + 1) * 32 },
      ];
      offset = next === undefined ? 0 : offset + 1;
    },
  };
  const frame = { getByRole: role => role === "group" ? { last: () => ({ getByRole: () => input }) } : menu };
  const subjects = await discoverSubjects(frame, "UBC-V");
  assert.deepEqual(subjects.map(item => item.label), ["Subject 1", "Subject 1", "Subject 3"]);
  assert.equal(new Set(subjects.map(item => item.id)).size, 3);
});
