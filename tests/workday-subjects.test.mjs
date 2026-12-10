import test from "node:test";
import assert from "node:assert/strict";
import { errors } from "playwright";
import { SubjectExportError, collectSubjects, discoverSubjects, findRequestedSubjects, resolveSubjectDisplayName } from "../scripts/workday/subjects.mjs";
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

function mockCalendar(headings) {
  return async url => {
    const heading = headings[url.split("/").at(-1)];
    return heading
      ? { ok: true, text: async () => `<h2>Unrelated heading</h2><h2 class="subject"><span>${heading}</span></h2>` }
      : { ok: false, status: 404 };
  };
}

test("Calendar resolution uses the subject's campus and decodes the matching h2", async () => {
  const headers = {
    cpscv: "CPSC_V: Computer Science",
    mathv: "MATH_V: Mathematics",
    statv: "STAT_V: Statistics",
    testso: "<b>TESTS_O</b>: Hist&#111;ry &amp;&nbsp;Culture &#x2013; &#201;tudes",
  };
  const fetchCalendar = mockCalendar(headers);
  for (const [code, expected] of [
    ["CPSC_V", "Computer Science"], ["MATH_V", "Mathematics"], ["STAT_V", "Statistics"],
    ["TESTS_O", "History & Culture – Études"],
  ]) {
    const expectedCampus = code.endsWith("_V") ? "vancouver" : "okanagan";
    const expectedSlug = code.replace("_", "").toLowerCase();
    assert.equal(await resolveSubjectDisplayName(code, async url => {
      assert.equal(url, `https://${expectedCampus}.calendar.ubc.ca/course-descriptions/subject/${expectedSlug}`);
      return fetchCalendar(url);
    }), expected);
  }
  await assert.rejects(resolveSubjectDisplayName("CPSC_V", mockCalendar({ cpscv: "MATH_V: Mathematics" })),
    { constructor: SubjectExportError, message: /CPSC_V/ });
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
        evaluateAll: async read => read(matches().map(({ label, id }) => ({
          id, getAttribute: attribute => attribute === "aria-label" ? label : null,
        }))),
      };
    },
  };
  const frame = { getByRole: role => role === "group" ? { last: () => ({ getByRole: () => input }) } : menu };
  return { frame, searches, keys };
}

test("targeted lookup falls back to exact codes when the Calendar lookup fails", async () => {
  const computing = { id: "cpsc", label: "CPSC_V - Computer Science (Vancouver)" };
  const math = { id: "math", label: "Mathematics (MATH_V)" };
  const { frame, searches, keys } = mockSubjectSearch({
    CPSC_V: [{ id: "other", label: "ACPSC_V - Other" }, computing],
    MATH_V: [math],
  });
  assert.deepEqual(await findRequestedSubjects(frame, "UBC-V", ["CPSC_V", "MATH_V"], { fetchFn: mockCalendar({}) }),
    [computing, math]);
  assert.deepEqual(searches, ["CPSC_V", "MATH_V"]);
  assert.deepEqual(keys.map(([, key]) => key), ["Escape", "Enter", "Enter", "Escape", "Escape", "Enter", "Enter", "Escape"]);
});

test("targeted lookup searches by Calendar name and prefers exact Workday labels", async () => {
  const computing = { id: "cpsc", label: "COMPUTER SCIENCE (Vancouver)" };
  const math = { id: "math", label: "Mathematics (Vancouver)" };
  const statistics = { id: "stat", label: "Statistics (Vancouver)" };
  const { frame, searches } = mockSubjectSearch({
    "Computer Science": [
      { id: "applied", label: "Applied Computer Science (Vancouver)" },
      { id: "wrong-campus", label: "Computer Science (Okanagan)" },
      { id: "suffix", label: "Computer Science Special Topics (Vancouver)" },
      { id: "code", label: "Legacy CPSC_V - Computer Science" },
      { id: "bare", label: "Computer Science" },
      computing,
    ],
    Mathematics: [{ id: "topics", label: "Mathematics Special Topics (Vancouver)" }, math],
    Statistics: [{ id: "applied-stats", label: "Applied Statistics (Vancouver)" }, statistics],
  });
  const fetchFn = mockCalendar({
    cpscv: "CPSC_V: Computer Science", mathv: "MATH_V: Mathematics", statv: "STAT_V: Statistics",
  });
  assert.deepEqual(await findRequestedSubjects(frame, "UBC-V", ["CPSC_V", "MATH_V", "STAT_V"], { fetchFn }),
    [computing, math, statistics]);
  assert.deepEqual(searches, ["Computer Science", "Mathematics", "Statistics"]);
});

test("targeted lookup uses the requested city and reports the Calendar name for missing options", async () => {
  const fetchFn = mockCalendar({ cosco: "COSC_O: Computer Science", matho: "MATH_O: Mathematics" });
  const computing = { id: "cosc", label: "Computer Science, Faculty of Science (Okanagan)" };
  const unrelated = { id: "applied", label: "Applied Computer Science (Okanagan)" };
  const otherCampus = { id: "van", label: "Computer Science (Vancouver)" };
  const math = { id: "math", label: "Mathematics" };
  const matching = mockSubjectSearch({
    "Computer Science": [unrelated, otherCampus, computing],
    Mathematics: [{ id: "topics", label: "Mathematics Special Topics (Okanagan)" }, math],
  });
  assert.deepEqual(await findRequestedSubjects(matching.frame, "UBC-O", ["COSC_O", "MATH_O"], { fetchFn }),
    [computing, math]);

  const missing = mockSubjectSearch({ "Computer Science": [unrelated, otherCampus] });
  await assert.rejects(findRequestedSubjects(missing.frame, "UBC-O", ["COSC_O"], { fetchFn }),
    { constructor: SubjectExportError, message: "未在 Course Subject 中找到学科：COSC_O（Computer Science）" });
});

test("targeted lookup reports missing codes and closes the menu", async () => {
  for (const results of [{ MISSING_V: [] }, {}]) {
    const { frame, keys } = mockSubjectSearch(results);
    await assert.rejects(findRequestedSubjects(frame, "UBC-V", ["MISSING_V"], { fetchFn: mockCalendar({}) }),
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
