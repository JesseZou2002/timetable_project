import { useEffect, useState } from "react";
import type { AuthStatus } from "../src/models/index.js";
import { api } from "./api.js";
import { useI18n } from "./I18nContext.js";

/** External navigation never changes authenticated state; only the server does. */
export function AccountMenu() {
  const { t } = useI18n();
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    let requestVersion = 0;

    async function refresh() {
      const version = ++requestVersion;
      try {
        const result = await api.authStatus();
        if (active && version === requestVersion) { setStatus(result.data); setUnavailable(false); }
      } catch {
        if (active && version === requestVersion) {
          // An unverifiable or expired state must not keep a stale username.
          setStatus(null); setUnavailable(true);
        }
      }
    }

    void refresh();
    window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, []);

  const username = status?.authenticated ? status.user.cwlUsername : t("account.guest");
  const workdayUrl = "https://myworkday.ubc.ca";

  return <div className="account-controls">
    <a className="workday-login" href={workdayUrl} target="_blank" rel="noopener noreferrer" aria-label={t(status?.authenticated ? "workday.open" : "account.signIn")} title={t("account.workdayTab")}>
      <span>{status?.authenticated ? t("workday.open") : t("account.signIn")}</span>
      <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M14 4h6v6m0-6L10 14M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5" /></svg>
    </a>
    <details className="account-menu">
      <summary className="account-summary" aria-label={t("account.label", { username })}>
        <span className="account-avatar" role="img" aria-label={t("account.avatar")}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><circle cx="12" cy="8" r="3.5" /><path d="M5 21v-2a7 7 0 0 1 14 0v2" /></svg>
        </span>
        <span className="account-name">{username}</span>
        <svg className="account-chevron" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true"><path d="m3 4.5 3 3 3-3" /></svg>
      </summary>
      <div className="account-popover">
        <p className="account-popover-title">{status?.authenticated ? t("account.verified") : t("account.guestTitle")}</p>
        <p role="status">{unavailable ? t("account.unavailable") : status?.authenticated
          ? t("account.userNote", { username: status.user.cwlUsername })
          : t("account.guestNote")}</p>
      </div>
    </details>
  </div>;
}
