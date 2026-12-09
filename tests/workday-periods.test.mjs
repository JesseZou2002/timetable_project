import test from "node:test";
import assert from "node:assert/strict";
import { discoverCurrentAndFutureTerms, extractCampusTerms, PeriodDiscoveryError, readPeriodMenu } from "../scripts/workday/periods.mjs";

const periods = {
  "Past Periods": ["2025-26 Winter Term 2 (UBC-V)"],
  "Current Periods": [
    "2026-27 Winter Term 2 (UBC-V) 2027-01-11 - 2027-04-14",
    "2026-27 Winter Term 2 (UBC-O) 2027-01-11 - 2027-04-14",
  ],
  "Future Periods": [
    "2026-27 Winter Term 2 (UBC-V)",
    "2027 Summer Term 1 (UBC-V)",
    "2027 Summer Term 2 (UBC-V) 2027-07-05 – 2027-08-12",
    "2027 Summer Term 2 (UBC-O)",
  ],
};

test("campus extraction normalizes labels and keeps the first occurrence of each term", () => {
  const entries = [...periods["Current Periods"], ...periods["Future Periods"], "  2027\n Summer Term 1  (UBC-V) "];
  assert.deepEqual(extractCampusTerms(entries, "UBC-V"),
    ["2026-27 Winter Term 2", "2027 Summer Term 1", "2027 Summer Term 2"]);
  assert.deepEqual(extractCampusTerms(entries, "UBC-O"), ["2026-27 Winter Term 2", "2027 Summer Term 2"]);
});

function mockForm(entriesByCategory, { inline = false } = {}) {
  let visible = false;
  let category;
  let batch;
  const visited = [];
  let escapes = 0;
  const input = {
    async click() { assert.equal(visible, false); visible = true; },
    async press(key) {
      assert.equal(key, "Escape");
      escapes++;
      if (category) category = undefined;
      else visible = false;
    },
  };
  const popup = {
    last() { return this; },
    async isVisible() { return visible; },
    async waitFor({ state }) { assert.equal(visible, state === "visible"); },
    getByRole(_role, { name }) { return this.getByText(name); },
    getByText(name) {
      return {
        or() { return this; },
        first() { return this; },
        async isVisible() { return visible && !category && !inline && name in entriesByCategory; },
        async click() { category = name; batch = 0; visited.push(name); },
      };
    },
    async evaluate(callback, { category: requested, opened, advance }) {
      assert.equal(callback, readPeriodMenu);
      assert.equal(visible, true);
      assert.equal(advance, true);
      if (inline) return { entries: entriesByCategory[requested], hasGroup: true, scrolled: false };
      if (!category) return { entries: [] };
      assert.equal(requested, category);
      assert.equal(opened, true);
      const entries = entriesByCategory[category];
      const scrolled = batch * 2 + 2 < entries.length;
      const rendered = entries.slice(batch * 2, batch * 2 + 2);
      if (scrolled) batch++;
      return { entries: rendered, empty: !entries.length, scrolled };
    },
  };
  return {
    form: { frame: {
      locator: selector => { assert.match(selector, /menu/); return popup; },
      getByRole: (role, { name }) => {
        assert.equal(role, "textbox");
        assert.equal(name, "Start Date within");
        return input;
      },
    } },
    visited,
    escapes: () => escapes,
    isOpen: () => visible,
  };
}

test("discovery reads and scrolls Current and Future categories without visiting Past", async () => {
  const mock = mockForm(periods);
  assert.deepEqual(await discoverCurrentAndFutureTerms(mock.form, "UBC-V"),
    ["2026-27 Winter Term 2", "2027 Summer Term 1", "2027 Summer Term 2"]);
  assert.deepEqual(mock.visited, ["Current Periods", "Future Periods"]);
  assert.equal(mock.escapes(), 4);
  assert.equal(mock.isOpen(), false);
});

test("discovery uses inline groups and reports when the campus has no available terms", async () => {
  const mock = mockForm(periods, { inline: true });
  assert.deepEqual(await discoverCurrentAndFutureTerms(mock.form, "UBC-O"),
    ["2026-27 Winter Term 2", "2027 Summer Term 2"]);
  assert.deepEqual(mock.visited, []);
  assert.equal(mock.escapes(), 2);

  const pastOnly = mockForm({ ...periods, "Current Periods": [], "Future Periods": [] });
  await assert.rejects(discoverCurrentAndFutureTerms(pastOnly.form, "UBC-V"),
    { constructor: PeriodDiscoveryError, message: /Current Periods 和 Future Periods 中未找到 UBC-V/ });
  assert.equal(pastOnly.isOpen(), false);
});

test("menu reading scopes flat headings and explicitly named groups", () => {
  const popup = menuNode("menu");
  const currentHeading = menuNode("heading", "Current Periods", popup);
  const current = menuNode("menuitemcheckbox", periods["Current Periods"][0], popup);
  const pastHeading = menuNode("heading", "Past Periods", popup);
  const past = menuNode("menuitemcheckbox", periods["Past Periods"][0], popup);
  const otherHeading = menuNode("heading", "Other Options", popup);
  const other = menuNode("option", "2028 Summer Term 2 (UBC-V)", popup);
  const futureGroup = menuNode("group", "", popup, { "aria-label": "Future Periods" });
  const future = menuNode("option", periods["Future Periods"][1], futureGroup);
  popup.querySelectorAll = () => [currentHeading, current, pastHeading, past, otherHeading, other, futureGroup, future];

  assert.deepEqual(readPeriodMenu(popup, { category: "Current Periods" }).entries, [current.textContent]);
  assert.deepEqual(readPeriodMenu(popup, { category: "Future Periods" }).entries, [future.textContent]);
});

function menuNode(role, textContent = "", parentElement = null, attributes = {}) {
  return {
    textContent,
    innerText: textContent,
    parentElement,
    matches(selector) { return selector.includes(`[role="${role}"]`) || (role.startsWith("menuitem") && selector.includes('[role^="menuitem"]')); },
    closest(selector) { return this.matches(selector) ? this : parentElement?.closest(selector); },
    getAttribute(name) { return attributes[name] ?? null; },
    hasAttribute(name) { return name in attributes; },
    getClientRects() { return [{}]; },
    querySelector() { return null; },
  };
}
