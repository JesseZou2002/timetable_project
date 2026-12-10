import test from "node:test";
import assert from "node:assert/strict";
import { errors } from "playwright";
import { SubjectExportError, collectSubjects, discoverSubjects, findRequestedSubjects } from "../scripts/workday/subjects.mjs";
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

test("a subset completes after all requested groups finish and uses the deduplicated total", async () => {
  const saved = [];
  const groups = [rows(0, 2), rows(1, 3), []];
  const result = await collectSubjects(["A", "B", "Empty"], null, { limit: 4 }, async (subject, checkpoint) => {
    const data = groups.shift();
    await checkpoint(data);
    return { rows: data, expectedTotal: data.length, reason: "complete" };
  }, async (data, total, reason) => saved.push({ count: data.length, total, reason }));

  assert.deepEqual(result.rows, rows(0, 3));
  assert.deepEqual(result.partitions.map(item => item.expectedSectionCount), [2, 2, 0]);
  assert.equal(result.expectedTotal, 3);
  assert.equal(result.reason, "complete");
  assert.deepEqual(saved.at(-1), { count: 3, total: 3, reason: "complete" });
});

test("a subset remains incomplete if a requested group stops or reports a mismatched count", async () => {
  for (const reason of ["no-new-results", "requested-limit", "complete"]) {
    const result = await collectSubjects(["A", "B", "C"], null, options, async subject => {
      assert.notEqual(subject, "C");
      if (subject === "A") return { rows: rows(0, 2), expectedTotal: 2, reason: "complete" };
      return { rows: rows(2, 3), expectedTotal: 2, reason };
    });
    assert.equal(result.reason, "subject-incomplete");
    assert.equal(result.expectedTotal, null);
    assert.deepEqual(result.rows, rows(0, 3));
    assert.equal(result.partitions.at(-1).stopReason, reason);
  }
});

function mockSubjectSearch(results) {
  const searches = [];
  const keys = [];
  const input = {
    fill: async code => searches.push(code),
    dispatchEvent: async (event, { key }) => keys.push([event, key]),
  };
  const menu = {
    getByText: pattern => pattern.test("0 item(s)"),
    getByRole(role, { name }) {
      assert.equal(role, "menuitemradio");
      const matches = () => (results[searches.at(-1)] ?? []).filter(({ label }) => name.test(label));
      return {
        filter({ visible }) { assert.equal(visible, true); return this; },
        or(empty) {
          assert.equal(empty, true);
          return { first: () => ({ waitFor: async () => {
            if (!matches().length && results[searches.at(-1)] === undefined) throw new errors.TimeoutError();
          } }) };
        },
        count: async () => matches().length,
        evaluate: async read => {
          const { label, id } = matches()[0];
          return read({ id, getAttribute: attribute => attribute === "aria-label" ? label : null });
        },
      };
    },
  };
  const frame = { getByRole: role => role === "group" ? { last: () => ({ getByRole: () => input }) } : menu };
  return { frame, searches, keys };
}

test("targeted lookup searches each code and uses exact matches in option labels", async () => {
  const computing = { id: "cpsc", label: "CPSC_V - Computer Science (Vancouver)" };
  const math = { id: "math", label: "Mathematics (MATH_V)" };
  const { frame, searches, keys } = mockSubjectSearch({
    CPSC_V: [{ id: "other", label: "ACPSC_V - Other" }, computing],
    MATH_V: [math],
  });
  assert.deepEqual(await findRequestedSubjects(frame, ["CPSC_V", "MATH_V"]), [computing, math]);
  assert.deepEqual(searches, ["CPSC_V", "MATH_V"]);
  assert.deepEqual(keys.map(([, key]) => key), ["Escape", "Enter", "Enter", "Escape", "Escape", "Enter", "Enter", "Escape"]);
});

test("targeted lookup reports missing codes and closes the menu", async () => {
  for (const results of [{ MISSING_V: [] }, {}]) {
    const { frame, keys } = mockSubjectSearch(results);
    await assert.rejects(findRequestedSubjects(frame, ["MISSING_V"]),
      { constructor: SubjectExportError, message: "未在 Course Subject 中找到学科：MISSING_V" });
    assert.deepEqual(keys.at(-1), ["keydown", "Escape"]);
  }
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
