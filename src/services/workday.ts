import type { Course, Section, Term, WorkdayLink } from "../models/index.js";

export const WORKDAY_HOME = "https://myworkday.ubc.ca";

export function resolveWorkdayLink(section: Section, course: Course, term: Term): WorkdayLink {
  const info = { sectionId: section.id, courseCode: course.code, sectionCode: section.code, termName: term.name };
  if (section.workdayLinkStatus === "VERIFIED" && section.workdayVerifiedAt && section.workdayUrl) {
    try {
      const url = new URL(section.workdayUrl);
      const credentialKeys = /^(?:token|access_token|refresh_token|id_token|session|sessionid|session_id|password|authorization|auth|ticket|code|samlresponse)$/i;
      const hasCredentials = [...url.searchParams.keys()].some(key => credentialKeys.test(key)) ||
        /(?:^|[?&;])(?:access_token|token|session|sessionid|password|ticket|samlresponse)=/i.test(url.hash.slice(1));
      if (url.protocol === "https:" && url.hostname === "myworkday.ubc.ca" && !url.port && !url.username && !url.password && !hasCredentials) {
        return { ...info, url: section.workdayUrl, mode: "SECTION", reason: "VERIFIED_SECTION_LINK", message: "请在 Workday 页面手动完成选课。" };
      }
    } catch { /* Invalid catalog links fall back to the trusted homepage. */ }
  }
  return { ...info, url: WORKDAY_HOME, mode: "HOME", reason: "NO_VERIFIED_SECTION_LINK", message: "打开 Workday 后，请按学期、课程代码和 Section 手动搜索并选课。" };
}
