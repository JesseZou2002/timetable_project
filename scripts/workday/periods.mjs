const CATEGORIES = ["Current Periods", "Future Periods"];
const FIELD = { name: "Start Date within", exact: true };
const POPUP = ':is([role="menu"], [role="listbox"]):visible:not(:is([role="menu"], [role="listbox"]) *)';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export class PeriodDiscoveryError extends Error {}

/** Entries come from the Current and Future prompt categories, in display order. */
export function extractCampusTerms(entries, campus) {
  const terms = new Set();
  for (const entry of entries) {
    const match = /^(.+?)\s*\((UBC-[VO])\)/.exec(entry.replace(/\s+/g, " ").trim());
    if (match?.[2] === campus && match[1].trim()) terms.add(match[1].trim());
  }
  return [...terms];
}

/** Read the rendered menu, including options in named or inline groups. */
export function readPeriodMenu(menu, { category, opened, advance }) {
  const options = '[role="option"], [role^="menuitem"]';
  const headings = '[role="heading"], h1, h2, h3, h4, h5, h6';
  const groups = '[role="group"], [role="menu"], [role="listbox"]';
  const periodGroup = /^(.+?\bPeriods)(?:$|\s*[,:(])/i;
  const normalize = text => (text ?? "").replace(/\s+/g, " ").trim();
  const name = node => normalize(node.getAttribute("aria-label") ||
    node.getAttribute("aria-labelledby")?.split(/\s+/).map(id => node.ownerDocument.getElementById(id)?.textContent).join(" ") ||
    node.textContent);
  const categoryName = label => periodGroup.exec(label)?.[1] ?? label;
  const groupName = node => {
    if (node.hasAttribute("aria-label") || node.hasAttribute("aria-labelledby")) return categoryName(name(node));
    const heading = node.querySelector(`:scope > :is(${headings})`);
    return heading ? categoryName(name(heading)) : "";
  };
  const visible = node => node.getClientRects().length > 0 && !node.closest('[aria-hidden="true"]');

  let inlineGroup = "";
  let hasGroup = false;
  let otherGroupVisible = false;
  const rows = [];
  for (const node of menu.querySelectorAll(`${groups}, ${headings}, ${options}`)) {
    if (!visible(node)) continue;
    if (node.matches(groups)) {
      const label = groupName(node);
      if (label === category) hasGroup = true;
      if (periodGroup.test(label) && label !== category) otherGroupVisible = true;
      continue;
    }
    if (node.matches(headings)) {
      if (!node.closest(options) && node.closest(groups) === menu) {
        inlineGroup = categoryName(name(node));
        if (inlineGroup === category) hasGroup = true;
        if (periodGroup.test(inlineGroup) && inlineGroup !== category) otherGroupVisible = true;
      }
      continue;
    }
    if (node.parentElement.closest(options)) continue;
    const label = name(node);
    if (periodGroup.test(label)) {
      const heading = categoryName(label);
      if (heading !== category) otherGroupVisible = true;
      if (node.getAttribute("aria-expanded") === "true") {
        inlineGroup = heading;
        if (heading === category) hasGroup = true;
      }
      continue;
    }
    let scope = "";
    for (let group = node.closest(groups); group && group !== menu; group = group.parentElement.closest(groups)) {
      scope = groupName(group);
      if (scope) break;
    }
    scope ||= inlineGroup;
    const entry = [normalize(node.textContent), label, normalize(node.getAttribute("title"))]
      .find(value => /\(UBC-[VO]\)/.test(value));
    if (entry) rows.push({ node, scope, entry });
  }

  const scoped = rows.filter(({ scope }) => scope === category || (!scope && opened && !hasGroup && !otherGroupVisible));
  const empty = /\b(?:0 item\(s\)|no (?:items|options|results)\b)/i.test(menu.innerText);
  let scrolled = false;
  if (advance && scoped.length) {
    for (let node = scoped[0].node.parentElement; node; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight && /(auto|scroll)/.test(getComputedStyle(node).overflowY)) {
        const previous = node.scrollTop;
        node.scrollTop += Math.max(1, Math.floor(node.clientHeight * 0.75));
        scrolled = node.scrollTop !== previous;
        if (scrolled) node.dispatchEvent(new Event("scroll"));
        break;
      }
      if (node === menu) break;
    }
  }
  return { entries: scoped.map(({ entry }) => entry), hasGroup, empty, scrolled };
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
  // Escape can return from the category to the root before closing the menu.
  for (let depth = 0; depth < 2 && await popup.isVisible(); depth++) {
    await input.press("Escape", { timeout: 5000 });
  }
  await popup.waitFor({ state: "hidden", timeout: 5000 });
}

async function readCategory(popup, category) {
  const control = popup.getByText(category, { exact: true })
    .or(popup.getByRole("menuitem", { name: category, exact: true }))
    .or(popup.getByRole("option", { name: category, exact: true })).first();
  const entries = new Set();
  let opened = false;
  let settling = false;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const view = await popup.evaluate(readPeriodMenu, { category, opened, advance: true }, { timeout: 5000 });
    if (view.entries.length) {
      const before = entries.size;
      for (const entry of view.entries) entries.add(entry);
      if (!view.scrolled && settling && entries.size === before) return [...entries];
      settling = !view.scrolled;
    } else if ((opened || view.hasGroup) && view.empty) {
      return [...entries];
    } else if (!opened && await control.isVisible()) {
      await control.click({ timeout: 5000 });
      opened = true;
    }
    await pause(150);
  }
  throw new PeriodDiscoveryError(`无法读取 Start Date within 的 ${category} 学期选项。`);
}

export async function discoverCurrentAndFutureTerms(form, campus) {
  const input = form.frame.getByRole("textbox", FIELD);
  const popup = form.frame.locator(POPUP).last();
  const entries = [];
  for (const category of CATEGORIES) {
    try {
      await openPeriodPrompt(form, input, popup);
      entries.push(...await readCategory(popup, category));
    } finally {
      await closePeriodPrompt(input, popup);
    }
  }
  const terms = extractCampusTerms(entries, campus);
  if (!terms.length) throw new PeriodDiscoveryError(`在 Current Periods 和 Future Periods 中未找到 ${campus} 的学期。`);
  return terms;
}
