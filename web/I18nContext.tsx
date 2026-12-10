import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { formatError, LOCALE_TAGS, readStoredLocale, translate, writeStoredLocale } from "./i18n.js";
import type { Locale, MessageKey, MessageParams } from "./i18n.js";

interface I18nValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  t: (key: MessageKey, params?: MessageParams) => string;
  formatError: (error: unknown, fallback?: MessageKey) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState(() => readStoredLocale());

  useEffect(() => {
    writeStoredLocale(locale);
    document.documentElement.lang = LOCALE_TAGS[locale];
    document.title = translate(locale, "app.title");
    document.querySelector('meta[name="description"]')?.setAttribute("content", translate(locale, "app.description"));
  }, [locale]);

  return <I18nContext.Provider value={{
    locale,
    setLocale,
    toggleLocale: () => setLocale(current => current === "en" ? "zh" : "en"),
    t: (key, params) => translate(locale, key, params),
    formatError: (error, fallback) => formatError(locale, error, fallback),
  }}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be called within I18nProvider");
  return value;
}

export function LanguageSwitcher() {
  const { locale, setLocale, t } = useI18n();
  return <div className="language-switcher" role="group" aria-label={t("language.label")}>
    {(["en", "zh"] as const).map(language => <button key={language} type="button" lang={LOCALE_TAGS[language]}
      aria-pressed={locale === language} onClick={() => setLocale(language)}>{t(`language.${language}`)}</button>)}
  </div>;
}
