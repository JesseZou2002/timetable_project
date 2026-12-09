const CATEGORIES = [
  { name: "Current Periods", yearLimit: Infinity, termLimit: Infinity },
  { name: "Future Periods", yearLimit: 2, termLimit: 1 },
];
const FIELD = { name: "Start Date within", exact: true };
const MENU = ':is([role="menu"], [role="listbox"], [role="tree"], [data-automation-id="promptMenu"])';
const POPUP = `${MENU}:visible:not(${MENU} *, [aria-hidden="true"], [aria-hidden="true"] *)`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class PeriodDiscoveryError extends Error {}

export function extractCampusTerms(entries, campus) {
  const targets = new Map();
  for (const entry of entries) {
    const match = /^(.+?)\s*\((UBC-[VO])\)/.exec(entry.replace(/\s+/g, " ").trim());
    if (!match || (campus !== "all" && campus !== match[2])) continue;
    const target = { campus: match[2], term: match[1].trim() };
    const key = `${target.campus}::${target.term}`;
    if (!targets.has(key)) targets.set(key, target);
  }
  return [...targets.values()];
}

/** Read the Academic Year branches or the checkbox leaves in the current menu. */
export function readPeriodMenu(menu, { kind, scroll, stopAfter, seen = [] }) {
  const options = [
    '[role^="menuitem"]', '[role="option"]', '[role="checkbox"]', '[role="treeitem"]', '[role="button"]',
    'button', 'label', '[data-automation-id="promptOption"]', '[data-automation-id="promptLeafNode"]',
  ].join(", ");
  const checkable = '[role="menuitemcheckbox"], [role="checkbox"], input[type="checkbox"], [aria-checked]';
  const yearName = /^(\d{4}-\d{2}\s+UBC-[VO]\s+Academic Year)(?:$|\s*[>›»❯,])/;
  const termName = /^.+?\s*\(UBC-[VO]\)/;
  const rows = new Set();
  let firstOption;
  for (const node of menu.querySelectorAll(options)) {
    if (!node.getClientRects().length || node.closest('[aria-hidden="true"]')) continue;
    const isCheckable = node.closest(checkable) || node.querySelector(checkable);
    const labels = [node.textContent, node.getAttribute("aria-label"), node.getAttribute("title")]
      .filter(Boolean).map(text => text.replace(/\s+/g, " ").trim());
    if (labels.some(text => /^(?:[←‹❮<]|Back(?: to |, ))/i.test(text))) continue;
    const label = kind === "years"
      ? labels.map(text => yearName.exec(text)?.[1]).find(Boolean)
      : isCheckable && labels.find(text => termName.test(text));
    if (!label) continue;
    rows.add(label);
    firstOption ??= node;
  }

  const entries = [...rows];
  const atLimit = stopAfter !== undefined && new Set([...seen, ...entries]).size >= stopAfter;
  let moved = false;
  if (scroll === "reset" || (scroll === "advance" && !atLimit)) {
    for (let node = firstOption?.parentElement ?? menu; node; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight && /(auto|scroll)/.test(node.ownerDocument.defaultView.getComputedStyle(node).overflowY)) {
        const previous = node.scrollTop;
        node.scrollTop = scroll === "reset" ? 0 : previous + Math.max(1, Math.floor(node.clientHeight * 0.75));
        moved = node.scrollTop !== previous;
        if (moved) node.dispatchEvent(new Event("scroll"));
        break;
      }
      if (node === menu) break;
    }
  }
  const text = menu.innerText.trim();
  return {
    entries, moved,
    empty: /^\s*(?:0 item\(s\)|no (?:items|options|results)(?: to display| available| found)?\.?)\s*$/im.test(text),
    header: text.split(/\r?\n/, 1)[0].replace(/^(?:[←‹❮<]\s*|Back(?: to |, ))/i, "").trim(),
  };
}

function branchControl(popup, label) {
  const name = new RegExp(`^${escape(label)}(?:\\s*[>›»❯])?(?:,.*)?$`);
  return popup.getByText(name)
    .or(popup.getByRole("menuitem", { name }))
    .or(popup.getByRole("option", { name }))
    .or(popup.getByRole("button", { name })).first();
}

function backControl(popup, year) {
  const label = escape(year);
  const backName = new RegExp(`^(?:[←‹❮<]\\s*|Back(?: to |, ))${label}$`, "i");
  return popup.getByText(backName)
    .or(popup.getByRole("button", { name: backName }))
    .or(popup.getByRole("button", { name: year, exact: true }))
    .or(popup.getByRole("button", { name: "Back", exact: true })).first();
}

async function openPeriodPrompt(form, input, popup) {
  await input.click({ timeout: 10000 });
  if (await popup.waitFor({ state: "visible", timeout: 1000 }).then(() => true, () => false)) return;
  const button = form.locator.getByRole("button", FIELD)
    .or(form.locator.getByRole("group", FIELD).locator('[data-automation-id="promptIcon"]')).first();
  await button.click({ timeout: 5000 });
  await popup.waitFor({ state: "visible", timeout: 10000 });
}

async function closePeriodPrompt(input, popup) {
  for (let depth = 0; depth < 3 && await popup.isVisible(); depth++) {
    await input.press("Escape", { timeout: 5000 });
  }
  await popup.waitFor({ state: "hidden", timeout: 5000 });
}

async function openCategory(form, input, popup, category) {
  try {
    await openPeriodPrompt(form, input, popup);
    await branchControl(popup, category).click({ timeout: 5000 });
  } catch {
    throw new PeriodDiscoveryError(`无法打开 Start Date within 的 ${category}。`);
  }
}

async function collectPeriodEntries(popup, kind, heading, limit = Infinity) {
  const entries = new Set();
  const read = settings => popup.evaluate(readPeriodMenu, { kind, ...settings }, { timeout: 5000 });
  const deadline = Date.now() + 15000;
  let stableSince;
  let reset = false;
  while (Date.now() < deadline) {
    const view = await read({
      scroll: reset ? "advance" : "reset",
      stopAfter: Number.isFinite(limit) ? limit : undefined,
      seen: Number.isFinite(limit) ? [...entries] : undefined,
    });
    if (!reset && view.moved) {
      reset = true;
      await pause(150);
      continue;
    }
    const before = entries.size;
    for (const entry of view.entries) {
      entries.add(entry);
      if (entries.size >= limit) return [...entries];
    }
    if (view.empty) return [...entries];
    if (view.moved || entries.size !== before || (!entries.size && view.header !== heading)) {
      stableSince = undefined;
    } else {
      stableSince ??= Date.now();
      if (Date.now() - stableSince >= (entries.size ? 450 : 1200)) return [...entries];
    }
    if (view.entries.length || view.header === heading) reset = true;
    await pause(150);
  }
  const message = `无法读取 Start Date within 的 ${heading} 选项。`;
  if (kind === "years" && !entries.size) throw new PeriodDiscoveryError(message);
  throw new Error(message);
}

async function openAcademicYear(popup, year) {
  const control = branchControl(popup, year);
  if (!await control.isVisible()) {
    const read = scroll => popup.evaluate(readPeriodMenu, { kind: "years", scroll }, { timeout: 5000 });
    const deadline = Date.now() + 15000;
    let reset = false;
    while (Date.now() < deadline && !await control.isVisible()) {
      const { entries, moved } = await read(reset ? "advance" : "reset");
      if (reset && entries.length && !moved) break;
      if (moved || entries.length) reset = true;
      await pause(150);
    }
  }
  await control.click({ timeout: 5000 });
}

export async function discoverCurrentAndFutureTerms(form, campus) {
  const input = form.frame.getByRole("textbox", FIELD);
  const popup = form.frame.locator(POPUP).last();
  const entries = [];
  for (const { name, yearLimit, termLimit } of CATEGORIES) {
    try {
      await openCategory(form, input, popup, name);
      const years = await collectPeriodEntries(popup, "years", name, yearLimit);
      const matchingYears = years.filter(year => campus === "all" || year.includes(campus));
      for (const [index, year] of matchingYears.entries()) {
        await openAcademicYear(popup, year);
        entries.push(...await collectPeriodEntries(popup, "terms", year, termLimit));
        if (index === matchingYears.length - 1) break;
        const back = backControl(popup, year);
        const returned = await back.isVisible() && await back.click({ timeout: 5000 }).then(() => true, () => false);
        if (!returned) {
          await closePeriodPrompt(input, popup);
          await openCategory(form, input, popup, name);
        }
      }
    } finally {
      await closePeriodPrompt(input, popup);
    }
  }
  const targets = extractCampusTerms(entries, campus);
  if (!targets.length) throw new PeriodDiscoveryError(`在 Current Periods 和 Future Periods 中未找到 ${campus} 的学期。`);
  return targets;
}
