import test from "node:test";
import assert from "node:assert/strict";
import { discoverCurrentAndFutureTerms, extractCampusTerms, PeriodDiscoveryError, readPeriodMenu } from "../scripts/workday/periods.mjs";

const oYear = "2026-27 UBC-O Academic Year";
const vYear = "2026-27 UBC-V Academic Year";
const previousVYear = "2025-26 UBC-V Academic Year";
const laterVYear = "2027-28 UBC-V Academic Year";
const laterOYear = "2027-28 UBC-O Academic Year";
const winter = "2026-27 Winter Session";
const term1 = "2026-27 Winter Term 1";
const term2 = "2026-27 Winter Term 2";
const current = "Current Periods";
const future = "Future Periods";
const past = "Past Periods";
const target = (campus, term) => ({ campus, term });
const option = (campus, term) => `${term} (${campus}) (2026-09-01-2027-04-30)`;

const periods = {
  [future]: {
    [oYear]: [option("UBC-O", winter), option("UBC-O", term2), option("UBC-O", "2027 Summer Term 1")],
    [vYear]: [option("UBC-V", term2), option("UBC-V", "2027 Summer Session"),
      option("UBC-V", "2027 Summer Term 1"), option("UBC-V", "2027 Summer Term 2")],
    [laterOYear]: [option("UBC-O", "2027-28 Winter Session")],
    [laterVYear]: [option("UBC-V", "2027-28 Winter Session")],
  },
  [current]: {
    [oYear]: [option("UBC-O", winter), option("UBC-O", term1)],
    [vYear]: [option("UBC-V", winter), option("UBC-V", term1), option("UBC-V", "2026 Summer Session")],
    [previousVYear]: [option("UBC-V", "2026 Summer Term 2")],
  },
  [past]: { [previousVYear]: [option("UBC-V", "2025-26 Winter Term 2")] },
  "Non-Year": {},
};

test("term extraction keeps sessions and deduplicates by campus and term", () => {
  const entries = [
    `  ${winter.replace(" Winter", "\n Winter")}  (UBC-V) 2026-09-01 - 2027-04-30 `,
    option("UBC-O", winter), option("UBC-V", winter), option("UBC-V", term2), vYear,
  ];
  assert.deepEqual(extractCampusTerms(entries, "all"),
    [target("UBC-V", winter), target("UBC-O", winter), target("UBC-V", term2)]);
  assert.deepEqual(extractCampusTerms(entries, "UBC-O"), [target("UBC-O", winter)]);
});

/** A virtualized Workday prompt with navigation headers and two rows per page. */
function mockForm(periods, { backButton = true, emptyMessage = true } = {}) {
  let visible = false;
  let path = [];
  let page = 0;
  const visited = [];
  const scrolled = [];
  const backs = [];
  const input = {
    async click() { assert.equal(visible, false); visible = true; },
    async press(key) {
      assert.equal(key, "Escape");
      if (path.length) path.pop();
      else visible = false;
      page = 0;
    },
  };
  const entries = () => path.length === 2 ? periods[path[0]][path[1]]
    : Object.keys(path.length ? periods[path[0]] : periods);
  const visibleEntries = () => entries().slice(page * 2, (page + 1) * 2);
  const popup = {
    last() { return this; },
    async isVisible() { return visible; },
    async waitFor({ state }) { assert.equal(visible, state === "visible"); },
    getByRole(_role, { name }) { return this.getByText(name); },
    getByText(name) {
      return locator(name);
    },
    async evaluate(callback, { kind, scroll, stopAfter, seen = [] }) {
      assert.equal(callback, readPeriodMenu);
      assert.equal(visible, true);
      assert.equal(kind, path.length === 2 ? "terms" : "years");
      const values = visibleEntries();
      const header = path.at(-1);
      let moved = false;
      if (scroll === "reset" && page) {
        page = 0;
        moved = true;
      } else if (scroll === "advance" && (page + 1) * 2 < entries().length &&
          !(stopAfter !== undefined && new Set([...seen, ...values]).size >= stopAfter)) {
        page++;
        moved = true;
        scrolled.push(path.join(" / "));
      }
      return { entries: values, header, moved, empty: emptyMessage && entries().length === 0 };
    },
  };
  function locator(name) {
    const matches = text => typeof name === "string" ? name === text : name.test(text);
    const find = () => {
      const header = path.at(-1);
      if (backButton && path.length === 2 && (matches(`← ${header}`) || matches("Back"))) return { back: true };
      const label = path.length < 2 && visibleEntries().find(label => matches(`${label} >`));
      return label && { label };
    };
    return {
      or(other) {
        const lookup = this.find;
        return { ...this, find: () => lookup() || other.find() };
      },
      first() { return this; },
      find,
      async isVisible() { return visible && Boolean(this.find()); },
      async click() {
        const item = this.find();
        assert.ok(item, `Could not click ${name}`);
        if (item.back) {
          backs.push(path.pop());
        } else {
          path.push(item.label);
          visited.push(path.join(" / "));
        }
        page = 0;
      },
    };
  }
  return {
    form: { frame: {
      locator(selector) { assert.match(selector, /menu/); return popup; },
      getByRole(role, { name }) {
        assert.equal(role, "textbox");
        assert.equal(name, "Start Date within");
        return input;
      },
    } },
    visited, scrolled, backs,
    isOpen: () => visible,
  };
}

test("both-campus discovery keeps all Current terms and one term per Future year", async () => {
  const mock = mockForm(periods);
  assert.deepEqual(await discoverCurrentAndFutureTerms(mock.form, "all"), [
    target("UBC-O", winter), target("UBC-O", term1), target("UBC-V", winter),
    target("UBC-V", term1), target("UBC-V", "2026 Summer Session"), target("UBC-V", "2026 Summer Term 2"),
    target("UBC-V", term2),
  ]);
  assert.deepEqual(mock.visited, [
    current, `${current} / ${oYear}`, `${current} / ${vYear}`, `${current} / ${previousVYear}`,
    future, `${future} / ${oYear}`, `${future} / ${vYear}`,
  ]);
  assert.deepEqual(mock.backs, [oYear, vYear, oYear]);
  assert.ok(mock.scrolled.includes(current));
  assert.ok(mock.scrolled.includes(`${current} / ${vYear}`));
  assert.ok(!mock.scrolled.some(path => path.startsWith(future)));
  assert.equal(mock.isOpen(), false);
});

test("campus filtering happens after the Future year limit and skips empty years", async () => {
  const oneEmptyYear = { ...periods, [current]: { ...periods[current], [oYear]: [] } };
  const mockO = mockForm(oneEmptyYear, { emptyMessage: false });
  assert.deepEqual(await discoverCurrentAndFutureTerms(mockO.form, "UBC-O"),
    [target("UBC-O", winter)]);
  assert.deepEqual(mockO.visited, [current, `${current} / ${oYear}`, future, `${future} / ${oYear}`]);

  const mockV = mockForm(periods, { backButton: false });
  assert.deepEqual(await discoverCurrentAndFutureTerms(mockV.form, "UBC-V"),
    [target("UBC-V", winter), target("UBC-V", term1), target("UBC-V", "2026 Summer Session"),
      target("UBC-V", "2026 Summer Term 2"), target("UBC-V", term2)]);
  assert.deepEqual(mockV.visited, [
    current, `${current} / ${vYear}`, current, `${current} / ${previousVYear}`, future, `${future} / ${vYear}`,
  ]);
  assert.equal(mockV.isOpen(), false);
});

test("discovery reports no matched terms and a missing required category", async () => {
  const noTerms = mockForm({ [current]: { [vYear]: [] }, [future]: { [oYear]: [] } });
  await assert.rejects(discoverCurrentAndFutureTerms(noTerms.form, "UBC-V"),
    { constructor: PeriodDiscoveryError, message: /未找到 UBC-V 的学期/ });
  assert.equal(noTerms.isOpen(), false);
  const noFuture = mockForm({ [current]: { [vYear]: [] } });
  await assert.rejects(discoverCurrentAndFutureTerms(noFuture.form, "UBC-V"),
    { constructor: PeriodDiscoveryError, message: /无法打开 Start Date within 的 Future Periods/ });
  assert.equal(noFuture.isOpen(), false);
});

test("menu reader distinguishes chevron branches, a back header and checkbox leaves", () => {
  const session = option("UBC-O", winter);
  const ordinaryOption = option("UBC-O", term1);
  const mockNode = (textContent, checked = false) => ({
    textContent,
    getAttribute: () => null,
    getClientRects: () => [{}],
    closest: selector => selector.includes("aria-checked") && checked,
    querySelector: () => null,
  });
  const menu = {
    innerText: `← ${oYear}\n${session}`,
    querySelectorAll: () => [mockNode(`← ${oYear}`), mockNode(`${vYear} >`), mockNode(session, true), mockNode(ordinaryOption)],
  };
  assert.deepEqual(readPeriodMenu(menu, { kind: "years" }).entries, [vYear]);
  assert.deepEqual(readPeriodMenu(menu, { kind: "terms" }),
    { entries: [session], moved: false, empty: false, header: oYear });
});
