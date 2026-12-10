import test from "node:test";
import assert from "node:assert/strict";
import messages from "../web/locales/messages.json" with { type: "json" };
import { DEFAULT_LOCALE, LOCALE_STORAGE_KEY, formatError, readStoredLocale, translate, writeStoredLocale } from "../web/i18n.ts";
import { formatWeekRange, weekdayLabels } from "../web/calendar.ts";

test("every message has two translations with matching interpolation placeholders", () => {
  const placeholders = value => [...new Set([...value.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]))].sort();
  for (const [key, message] of Object.entries(messages)) {
    assert.deepEqual(Object.keys(message).sort(), ["en", "zh"], key);
    for (const locale of ["en", "zh"]) {
      assert.equal(typeof message[locale], "string", key);
      assert.ok(message[locale].trim(), key);
    }
    assert.deepEqual(placeholders(message.en), placeholders(message.zh), key);
  }
});

test("translations interpolate both numbers and literal strings in either language", () => {
  assert.equal(translate("en", "section.selectedCount", { selected: 0, total: 2 }), "0 selected / 2");
  assert.equal(translate("zh", "section.selectedCount", { selected: 0, total: 2 }), "已选 0 / 2");
  assert.equal(translate("en", "prereq.choiceGroup", { group: "$&" }), "Group $& · Pick 1");
  assert.equal(translate("zh", "prereq.choiceGroup", { group: "A" }), "组A · 任选1");
});

test("locale storage accepts English and Chinese and defaults to English", () => {
  const saved = new Map();
  const storage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  assert.equal(DEFAULT_LOCALE, "en");
  assert.equal(readStoredLocale(storage), "en");
  for (const locale of ["zh", "en"]) {
    writeStoredLocale(locale, storage);
    assert.equal(saved.get(LOCALE_STORAGE_KEY), locale);
    assert.equal(readStoredLocale(storage), locale);
  }
  for (const invalid of ["", "zh-CN", "fr"]) {
    saved.set(LOCALE_STORAGE_KEY, invalid);
    assert.equal(readStoredLocale(storage), "en");
  }
});

test("locale helpers tolerate missing and throwing storage", () => {
  assert.equal(readStoredLocale(), "en");
  assert.doesNotThrow(() => writeStoredLocale("zh"));
  const denied = () => { throw new Error("Storage denied"); };
  assert.equal(readStoredLocale({ getItem: denied }), "en");
  assert.doesNotThrow(() => writeStoredLocale("zh", { setItem: denied }));
});

test("known API error codes override server text in both languages", () => {
  for (const code of ["SESSION_REQUIRED", "VERSION_CONFLICT", "TERM_MISMATCH", "DUPLICATE_SECTION", "COURSE_NOT_FOUND",
    "SECTION_NOT_FOUND", "SCHEDULE_NOT_FOUND", "SCHEDULE_ITEM_NOT_FOUND", "STORAGE_CORRUPTED", "STORAGE_UNAVAILABLE",
    "CATALOG_UNAVAILABLE", "BAD_REQUEST", "ORIGIN_NOT_ALLOWED", "INTERNAL_ERROR"]) {
    for (const locale of ["en", "zh"]) {
      assert.equal(formatError(locale, { code, message: "Raw server message" }), messages[`error.${code}`][locale]);
    }
  }
  assert.equal(formatError("en", { code: "VERSION_CONFLICT" }), "This schedule changed since you opened it. Try again with the latest version.");
  assert.equal(formatError("zh", { code: "STORAGE_CORRUPTED" }), "无法读取已保存的课表数据。");
  assert.equal(formatError("zh", { code: "FUTURE_CODE", message: "Raw server message" }), "Raw server message");
});

test("calendar labels and date ranges render in English and Chinese", () => {
  assert.deepEqual(weekdayLabels(), ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
  assert.deepEqual(weekdayLabels("zh"), ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]);
  assert.equal(formatWeekRange("2026-01-05", "2026-01-09"), "Jan 5 – Jan 9");
  assert.equal(formatWeekRange("2026-01-05", "2026-01-09", "zh"), "1月5日 — 1月9日");
});
