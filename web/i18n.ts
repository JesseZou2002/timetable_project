import messages from "./locales/messages.json" with { type: "json" };
import type { HttpErrorCode } from "../src/models/index.js";

export type Locale = "en" | "zh";
export type MessageKey = keyof typeof messages;
export type MessageParams = Record<string, string | number>;

export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_STORAGE_KEY = "ubc-timetable:locale";
export const LOCALE_TAGS = { en: "en", zh: "zh-CN" } satisfies Record<Locale, string>;

export function translate(locale: Locale, key: MessageKey, params?: MessageParams): string {
  return messages[key][locale].replace(/\{\{(\w+)\}\}/g, (token, name: string) =>
    params && Object.hasOwn(params, name) ? String(params[name]) : token,
  );
}

export function readStoredLocale(storage?: Pick<Storage, "getItem">): Locale {
  try {
    const locale = (storage ?? globalThis.window?.localStorage)?.getItem(LOCALE_STORAGE_KEY);
    return locale === "en" || locale === "zh" ? locale : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function writeStoredLocale(locale: Locale, storage?: Pick<Storage, "setItem">): void {
  try {
    (storage ?? globalThis.window?.localStorage)?.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Locale changes still take effect when browser storage is unavailable.
  }
}

const errorMessages = messages satisfies Record<`error.${HttpErrorCode | "network"}`, Record<Locale, string>>;

function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(errorMessages, key);
}

export function formatError(locale: Locale, error: unknown, fallback: MessageKey = "error.unknown"): string {
  if (typeof error === "object" && error !== null) {
    if ("code" in error && typeof error.code === "string") {
      const key = `error.${error.code}`;
      if (isMessageKey(key)) return translate(locale, key);
    }
    if ("message" in error && typeof error.message === "string" && error.message) return error.message;
  }
  return translate(locale, fallback);
}
