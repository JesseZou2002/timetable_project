/** Executed inside the results element; exports only course-list content. */
export function readResults(element) {
  const text = element.innerText;
  const count = /\b([\d,]+)\s+Results?\b/i.exec(text);
  const empty = /\b0\s+item\(s\)/i.test(text);
  const rows = [...element.querySelectorAll('[data-automation-id="compositeContainer"]')].map(card => {
    const headingNode = card.querySelector('[data-automation-id="compositeHeader"] [data-automation-id="promptOption"]');
    if (!headingNode) return null;
    const referenceNode = headingNode.closest('[data-automation-id^="selectedItem_"]');
    const summaryNode = card.querySelector('[data-automation-id="compositeSubHeaderOne"]');
    const meetingTexts = [...new Set([...card.querySelectorAll('[data-automation-id="promptOption"]')]
      .filter(node => node !== headingNode).map(node => node.getAttribute("aria-label") || node.textContent || "")
      .map(value => value.trim()).filter(value => /\d{4}-\d{2}-\d{2}/.test(value)))];
    return { heading: (headingNode.getAttribute("aria-label") || headingNode.textContent || "").trim(),
      reference: referenceNode?.getAttribute("data-automation-id")?.replace(/^selectedItem_/, "") ?? null,
      summary: (summaryNode?.getAttribute("title") || summaryNode?.textContent || "").trim(), meetingTexts,
      // Do not save full HTML, profile data, gateway URLs, cookies or tokens.
      detailsText: card.innerText.trim(),
    };
  }).filter(Boolean);
  return { total: count ? Number(count[1].replaceAll(",", "")) : empty ? 0 : null, rows };
}

/** Scroll the actual list viewport, including Workday's document scroller. */
export function advanceResults(element) {
  const last = [...element.querySelectorAll('[data-automation-id="compositeContainer"]')].at(-1);
  last?.scrollIntoView({ block: "end" });
  for (let node = element; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) {
      node.scrollTop = Math.min(node.scrollHeight, node.scrollTop + Math.max(500, node.clientHeight));
      return;
    }
  }
  const scroller = document.scrollingElement;
  if (scroller) scroller.scrollTop = Math.min(scroller.scrollHeight, scroller.scrollTop + window.innerHeight);
}
