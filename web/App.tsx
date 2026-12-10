import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Course, Schedule, Section, Term, WorkdayLink } from "../src/models/index.js";
import { api } from "./api.js";
import { addDays, dayEvents, formatWeekRange, localToday, minutes, monday, weekdayLabels } from "./calendar.js";
import { toggleSection } from "./selection.js";
import { AccountMenu } from "./AccountMenu.js";
import { RequirementsModal } from "./RequirementsModal.js";
import { LanguageSwitcher, useI18n } from "./I18nContext.js";
import { translate } from "./i18n.js";
import type { MessageKey } from "./i18n.js";

const palette = ["#437562", "#677BB0", "#BD8550", "#9B6D9C", "#58858F"];
const componentOrder: Section["component"][] = ["LECTURE", "LAB", "TUTORIAL", "SEMINAR", "OTHER"];
const defaultPlanName = translate("en", "plan.default");
const sampleCourseKeys: Partial<Record<string, MessageKey>> = {
  course_demo_320: "sample.courseA", course_demo_200: "sample.courseB",
};

function Icon({ name, className = "" }: { name: "calendar" | "search" | "plus" | "arrow" | "close" | "chevron" | "check"; className?: string }) {
  const paths = {
    calendar: <><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M7 3v4m10-4v4M3 11h18m-14 4h2m3 0h2m3 0h1m-11 3h2m3 0h2" /></>,
    search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    arrow: <><path d="M14 4h6v6m0-6L10 14M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5" /></>,
    close: <path d="m6 6 12 12M6 18 18 6" />,
    chevron: <path d="m9 5 7 7-7 7" />,
    check: <path d="m5 12 4 4L19 6" />,
  };
  return <svg className={`icon ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="details-modal" onCancel={onClose} onClick={event => { if (event.target === event.currentTarget) onClose(); }} aria-labelledby="details-title">
    <div className="flex items-center justify-between gap-4 mb-6"><h2 id="details-title" className="text-xl font-semibold">{title}</h2><button className="icon-button" onClick={onClose} aria-label={t("common.close")}><Icon name="close" /></button></div>
    {children}
  </dialog>;
}

export function App() {
  const { locale, t, formatError } = useI18n();
  const weekdays = weekdayLabels(locale);
  const [storage, setStorage] = useState<"memory" | "postgres">();
  const [terms, setTerms] = useState<Term[]>([]);
  const [termId, setTermId] = useState("");
  const [courses, setCourses] = useState<Course[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [plans, setPlans] = useState<Schedule[]>([]);
  const [planId, setPlanId] = useState("");
  const [week, setWeek] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ value: unknown } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [requirementsCourse, setRequirementsCourse] = useState<Course | null>(null);
  const [link, setLink] = useState<WorkdayLink | null>(null);
  const [linkError, setLinkError] = useState<{ value: unknown } | null>(null);
  const [planAction, setPlanAction] = useState<"create" | "rename" | "delete" | null>(null);
  const [planName, setPlanName] = useState("");

  const term = terms.find(value => value.id === termId);
  const schedule = plans.find(value => value.id === planId);
  const courseMap = useMemo(() => new Map(courses.map(c => [c.id, c])), [courses]);
  const sectionMap = useMemo(() => new Map(sections.map(s => [s.id, s])), [sections]);
  const selected = schedule?.items.find(item => item.id === selectedId);
  const selectedSection = selected && sectionMap.get(selected.sectionId);
  const selectedCourse = selectedSection && courseMap.get(selectedSection.courseId);
  const today = term ? localToday(term.timezone) : "";
  const colorFor = (courseId: string) => palette[Math.max(0, courses.findIndex(c => c.id === courseId)) % palette.length]!;
  const sampleTitleKey = (course: Course) => term?.dataSource === "sample" ? sampleCourseKeys[course.id] : undefined;
  const courseTitle = (course: Course) => {
    const key = sampleTitleKey(course);
    return key ? t(key) : course.title;
  };
  const displayPlanName = (plan: Schedule) => plan.name === defaultPlanName ? t("plan.default") : plan.name;
  const sectionComponent = (section: Section) => t(`section.component.${section.component}`);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const session = await api.session();
        const result = await api.terms();
        if (active) { setStorage(session.data.storage); setTerms(result); setTermId(result[0]?.id ?? ""); if (!result.length) setLoading(false); }
      } catch (err) { if (active) { setError({ value: err }); setLoading(false); } }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!termId) return;
    let active = true;
    setLoading(true); setError(null); setSelectedId(null); setSearch("");
    (async () => {
      try {
        const [catalog, existing] = await Promise.all([api.courses(termId), api.schedules(termId)]);
        const allSections = (await Promise.all(catalog.map(course => api.sections(course.id, termId)))).flat();
        const saved = existing.length ? existing : [(await api.create(defaultPlanName, termId)).data];
        if (!active) return;
        setCourses(catalog); setSections(allSections); setPlans(saved); setPlanId(saved[0]!.id);
        const currentTerm = terms.find(t => t.id === termId)!;
        const date = localToday(currentTerm.timezone);
        setWeek(monday(date >= currentTerm.startDate && date <= currentTerm.endDate ? date : currentTerm.startDate));
      } catch (err) { if (active) setError({ value: err }); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [termId, terms]);

  useEffect(() => {
    setLink(null); setLinkError(null);
    if (!selectedSection) return;
    let active = true;
    api.link(selectedSection.id).then(result => { if (active) setLink(result.data); })
      .catch(err => { if (active) setLinkError({ value: err }); });
    return () => { active = false; };
  }, [selectedSection]);

  async function mutate(operation: () => Promise<{ data: Schedule }>) {
    if (busy) return false;
    setBusy(true); setError(null);
    try {
      const result = await operation();
      setPlans(current => current.map(p => p.id === result.data.id ? result.data : p));
      return true;
    } catch (err) {
      setError({ value: err });
      // A multi-request cleanup can partially succeed before a network failure.
      // Re-read on any error to keep checkmarks consistent with saved data.
      if (schedule) {
        try { const fresh = await api.get(schedule.id); setPlans(current => current.map(p => p.id === fresh.data.id ? fresh.data : p)); }
        catch { /* Preserve the original error. */ }
      }
      return false;
    } finally { setBusy(false); }
  }

  async function createPlan() {
    if (!planName.trim() || !term || busy) return;
    setBusy(true); setError(null);
    try {
      const result = await api.create(planName.trim(), term.id);
      setPlans(current => [...current, result.data]); setPlanId(result.data.id); setPlanAction(null); setPlanName("");
    } catch (err) { setError({ value: err }); }
    finally { setBusy(false); }
  }

  function openPlanAction(action: typeof planAction) {
    setPlanName(action === "rename" && schedule ? displayPlanName(schedule) : "");
    setPlanAction(action);
  }

  async function renamePlan() {
    const name = planName.trim();
    if (!schedule || !name) return;
    if (name === displayPlanName(schedule) || await mutate(() => api.rename(schedule, name))) {
      setPlanAction(null);
    }
  }

  async function deletePlan() {
    if (!schedule || busy) return;
    setBusy(true); setError(null);
    try {
      await api.delete(schedule);
      const remaining = plans.filter(plan => plan.id !== schedule.id);
      setPlans(remaining); setPlanId(remaining[0]?.id ?? ""); setSelectedId(null);
      setPlanAction(null);
    } catch (err) {
      setError({ value: err });
      try {
        const fresh = await api.get(schedule.id);
        setPlans(current => current.map(plan => plan.id === fresh.data.id ? fresh.data : plan));
      } catch { /* Preserve the original error. */ }
    } finally { setBusy(false); }
  }

  const query = search.trim().toLowerCase();
  const shownCourses = courses.filter(course => {
    const key = sampleTitleKey(course);
    const titles = key ? [translate("en", key), translate("zh", key)] : [course.title];
    return titles.some(title => `${course.code} ${title}`.toLowerCase().includes(query));
  });
  const selectedSections = (schedule?.items ?? []).flatMap(item => { const s = sectionMap.get(item.sectionId); return s ? [s] : []; });
  const meetings = selectedSections.flatMap(s => s.meetings);
  const dayCount = meetings.some(m => m.dayOfWeek > 5) ? 7 : 5;
  const dates = week ? Array.from({ length: dayCount }, (_, i) => addDays(week, i)) : [];
  const startHour = Math.min(8, ...meetings.map(m => Math.floor(minutes(m.startTime) / 60)));
  const endHour = Math.max(18, ...meetings.map(m => Math.ceil(minutes(m.endTime) / 60)));
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);
  const scheduledCredits = [...new Set(selectedSections.map(s => s.courseId))].reduce((total, id) => total + (courseMap.get(id)?.credits ?? 0), 0);
  const conflictPairs = new Set(schedule?.conflicts.map(c => [...c.itemIds].sort().join(":")) ?? []);
  const noTime = selectedSections.filter(section => section.timeStatus !== "SCHEDULED");
  const itemCount = schedule?.items.length ?? 0;
  const weekdayLabel = (section: Section) => section.timeStatus === "TBA" ? t("section.tba") : section.timeStatus === "ASYNCHRONOUS" ? t("section.async") :
    `${[...new Set(section.meetings.map(m => weekdays[m.dayOfWeek - 1]))].join(" / ")} · ${section.meetings[0]?.startTime}–${section.meetings[0]?.endTime}`;

  return <div className="app-shell">
    <header className="site-header">
      <a href="/" className="brand"><span className="brand-mark"><Icon name="calendar" /></span><span>{t("app.brand")}<span className="brand-dot">.</span></span></a>
      <span className="header-divider" /><span className="text-sm text-stone-500 hidden sm:block">{t("app.tagline")}</span>
      <div className="header-account">{term?.dataSource === "sample" && <span className="demo-badge hidden lg:flex"><span className="status-dot" />{t("app.demo")}</span>}<LanguageSwitcher /><AccountMenu /></div>
    </header>

    <main className="page-wrap">
      <div className="page-heading">
        <div><p className="eyebrow">{t("app.eyebrow")}</p><h1>{t("app.title")}</h1><p className="text-sm text-stone-500 mt-2">{t("app.subtitle")}</p></div>
        <label className="term-control"><span>{t("app.term")}</span><select value={termId} disabled={loading || busy || !terms.length} onChange={e => { setPlans([]); setPlanId(""); setPlanAction(null); setTermId(e.target.value); }}>
          {!terms.length && <option value="">{loading ? t("common.loading") : t("app.noTerms")}</option>}{terms.map(term => <option key={term.id} value={term.id}>{term.id === "term_demo" && term.dataSource === "sample" ? t("sample.term") : term.name}</option>)}
        </select></label>
      </div>

      {error && <div className="error-banner" role="alert"><span>{formatError(error.value)}</span><button onClick={() => window.location.reload()} className="underline shrink-0">{t("common.reload")}</button></div>}

      <div className="workspace">
        <aside className="catalog-panel">
          <div className="px-6 pt-6 pb-5"><div className="flex items-center justify-between"><h2 className="font-semibold text-base">{t("catalog.title")}</h2><span className="counter">{courses.length}</span></div>
            <label className="search-box"><Icon name="search" /><input type="search" placeholder={t("catalog.placeholder")} aria-label={t("catalog.search")} value={search} onChange={e => setSearch(e.target.value)} maxLength={100} disabled={loading} /></label>
            <div className="flex items-center justify-between text-xs text-stone-500 mt-4"><span>{t("catalog.available")}</span><span>{t(shownCourses.length === 1 ? "catalog.count.one" : "catalog.count.many", { count: shownCourses.length })}</span></div>
          </div>
          <div className="catalog-list">
            {loading ? <div className="empty-sidebar" role="status">{t("catalog.loading")}</div> : !shownCourses.length ? <div className="empty-sidebar">{t(courses.length ? "catalog.noMatches" : "catalog.empty")}</div> : shownCourses.map(course => <article className="course-card" key={course.id}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="course-code"><span className="course-dot" style={{ backgroundColor: colorFor(course.id) }} />{course.code}</h3>
                <span className="text-xs text-stone-500 ml-auto">{t("common.credits", { count: course.credits ?? "—" })}</span>
                <button className="requirements-entry" aria-label={t("course.viewRequirementsFor", { course: course.code })}
                  onClick={event => { event.stopPropagation(); setRequirementsCourse(course); }}>{t("course.viewRequirements")}</button>
              </div>
              <p className="text-xs text-stone-500 mt-2 mb-4">{courseTitle(course)}</p>
              <div className="space-y-3">{componentOrder.map(component => {
                const group = sections.filter(s => s.courseId === course.id && s.component === component);
                if (!group.length) return null;
                const selectedCount = group.filter(s => schedule?.items.some(item => item.sectionId === s.id)).length;

                return <details className="section-group" key={component} open>
                  <summary className="section-group-heading">
                    <Icon name="chevron" />
                    <span>{t(`section.component.${component}`)}</span>
                    <span className="section-group-count">{selectedCount ? t("section.selectedCount", { selected: selectedCount, total: group.length }) : group.length}</span>
                  </summary>
                  <div className="space-y-2 pt-2">{group.map(section => {
                    const added = schedule?.items.find(item => item.sectionId === section.id);

                    return <div className="section-row" key={section.id}>
                      <div className="min-w-0"><p className="section-title">{sectionComponent(section)} <span className="text-stone-400 mx-1">·</span> {section.code}</p><p className="section-time">{weekdayLabel(section)}</p></div>
                      <button className={`add-button ${added ? "is-added" : ""}`} disabled={loading || busy || !schedule}
                        aria-pressed={Boolean(added)} aria-label={t(added ? "section.removeFor" : "section.addFor", { course: course.code, section: section.code })}
                        title={t(added ? "section.selected" : "section.add")}
                        onClick={() => schedule && void mutate(() => toggleSection(api, schedule, section, sectionMap, colorFor(course.id)))}>
                        <Icon name={added ? "check" : "plus"} />
                      </button>
                    </div>;
                  })}</div>
                </details>;
              })}</div>
            </article>)}
          </div>
          <div className="catalog-note"><span className="note-icon">i</span><p>{t(term?.dataSource === "sample" ? "catalog.sampleNote" : "catalog.workdayNote")}</p></div>
        </aside>

        <section className="calendar-panel" aria-label={t("calendar.title")}>
          <div className="calendar-toolbar">
            <div className="flex items-center gap-3"><span className="plan-icon"><Icon name="calendar" /></span><select aria-label={t("plan.selector")} value={planId} disabled={loading || busy || !plans.length} onChange={e => { setPlanId(e.target.value); setSelectedId(null); setPlanAction(null); }} className="plan-select">{!plans.length && <option value="">{t("app.title")}</option>}{plans.map(plan => <option key={plan.id} value={plan.id}>{displayPlanName(plan)}</option>)}</select></div>
            <div className="flex items-center gap-3"><span className="saved-status" role="status">{loading ? t("common.loading") : busy ? t("plan.saving") : schedule ? t("plan.saved") : ""}</span><button className="secondary-button" aria-expanded={planAction === "create"} onClick={() => openPlanAction(planAction === "create" ? null : "create")} disabled={loading || busy || !term}><Icon name="plus" />{t("plan.create")}</button></div>
          </div>
          {schedule && <div className="plan-actions">
            <button className="secondary-button" disabled={loading || busy} aria-expanded={planAction === "rename"} onClick={() => openPlanAction(planAction === "rename" ? null : "rename")}>{t("plan.rename")}</button>
            <button className="secondary-button" disabled={loading || busy} aria-expanded={planAction === "delete"} onClick={() => openPlanAction(planAction === "delete" ? null : "delete")}>{t("plan.delete")}</button>
          </div>}
          {(planAction === "create" || planAction === "rename") && <form key={planAction} className="new-plan-form" onSubmit={e => {
            e.preventDefault();
            void (planAction === "create" ? createPlan() : renamePlan());
          }}>
            <input aria-label={t("plan.name")} placeholder={t("plan.placeholder")} value={planName} onChange={e => setPlanName(e.target.value)} maxLength={80} autoFocus required />
            <button className="primary-button" disabled={busy || !planName.trim()}>{t(planAction === "create" ? "plan.createSubmit" : "plan.renameSubmit")}</button>
            <button type="button" className="icon-button" aria-label={t("common.cancel")} onClick={() => setPlanAction(null)}><Icon name="close" /></button>
          </form>}
          {planAction === "delete" && schedule && <form className="new-plan-form plan-delete-form" onSubmit={e => { e.preventDefault(); void deletePlan(); }}>
            <p>{t("plan.deleteConfirm", { name: displayPlanName(schedule) })}</p>
            <button className="secondary-button" type="button" autoFocus onClick={() => setPlanAction(null)}>{t("common.cancel")}</button>
            <button className="remove-button" disabled={busy}>{t("plan.delete")}</button>
          </form>}
          <div className="week-toolbar"><div><h2 className="font-semibold">{week ? formatWeekRange(week, addDays(week, dayCount - 1), locale) : t("calendar.week")}</h2><p className="text-xs text-stone-400 mt-1">{term?.timezone ?? t("calendar.view")}</p></div>
            <div className="flex items-center gap-1"><button className="icon-button" disabled={!week || loading} aria-label={t("calendar.previous")} onClick={() => setWeek(addDays(week, -7))}><Icon name="chevron" className="rotate-180" /></button><button className="today-button" disabled={!term || loading} onClick={() => term && setWeek(monday(localToday(term.timezone)))}>{t("calendar.thisWeek")}</button><button className="icon-button" disabled={!week || loading} aria-label={t("calendar.next")} onClick={() => setWeek(addDays(week, 7))}><Icon name="chevron" /></button></div>
          </div>

          <div className="calendar-scroll"><div className="calendar-grid" style={{ minWidth: dayCount === 7 ? 800 : 600 }}>
            <div className="calendar-days" style={{ gridTemplateColumns: `56px repeat(${dayCount}, minmax(0, 1fr))` }}><div className="time-heading">GMT{term ? new Intl.DateTimeFormat("en", { timeZone: term.timezone, timeZoneName: "shortOffset" }).formatToParts(new Date(`${week || today}T12:00:00Z`)).find(p => p.type === "timeZoneName")?.value.replace("GMT", "") : ""}</div>{dates.map((date, index) => <div className={`day-heading ${date === today ? "is-today" : ""}`} key={date}><span>{weekdays[index]}</span><strong>{Number(date.slice(8))}</strong></div>)}</div>
            <div className="calendar-body" style={{ gridTemplateColumns: `56px repeat(${dayCount}, minmax(0, 1fr))`, height: hours.length * 64 }}>
              <div className="time-axis">{hours.map(hour => <span key={hour} style={{ top: (hour - startHour) * 64 }}>{String(hour).padStart(2, "0")}:00</span>)}</div>
              {dates.map(date => <div className={`day-column ${date === today ? "today-column" : ""}`} key={date}>
                {dayEvents(date, schedule, sectionMap, courseMap).map(event => {
                  const conflict = schedule?.conflicts.some(c => c.itemIds.includes(event.item.id) && c.dates.includes(date));
                  return <button key={`${event.item.id}-${event.meeting.id}`} className={`calendar-event ${conflict ? "has-conflict" : ""}`} aria-label={t("calendar.viewEvent", { course: event.course.code, section: event.section.code, start: event.meeting.startTime, end: event.meeting.endTime })} onClick={() => setSelectedId(event.item.id)} style={{
                    top: (event.start - startHour * 60) / 60 * 64 + 2, height: Math.max(20, (event.end - event.start) / 60 * 64 - 4),
                    left: `calc(${event.lane / event.lanes * 100}% + 4px)`, width: `calc(${100 / event.lanes}% - 8px)`,
                    background: `${event.item.color}18`, color: event.item.color, borderLeftColor: event.item.color,
                  }}><strong>{event.course.code}</strong><span>{sectionComponent(event.section)} · {event.section.code}{conflict && ` · ${t("calendar.conflict")}`}</span><small>{event.meeting.startTime}–{event.meeting.endTime}</small></button>;
                })}
              </div>)}
              {!schedule?.items.length && !loading && <div className="empty-calendar"><span className="empty-calendar-icon"><Icon name="calendar" /></span><h3>{t("calendar.emptyTitle")}</h3><p>{t("calendar.emptyHint")}</p></div>}
              {loading && <div className="calendar-loading" role="status">{t("calendar.loading")}</div>}
            </div>
          </div></div>

          {noTime.length > 0 && <div className="unscheduled"><span>{t("calendar.unscheduled")}</span>{noTime.map(section => {
            const item = schedule?.items.find(item => item.sectionId === section.id);
            return <button key={section.id} onClick={() => setSelectedId(item?.id ?? null)}>{courseMap.get(section.courseId)?.code} · {section.code} <span>{t(section.timeStatus === "TBA" ? "section.tba" : "section.async")}</span></button>;
          })}</div>}
          <div className="calendar-footer"><div className="flex gap-5"><span>{t(itemCount === 1 ? "common.items.one" : "common.items.many", { count: itemCount })}</span><span>{t("common.credits", { count: scheduledCredits })}</span></div><span className={conflictPairs.size ? "conflict-label" : "text-stone-400"}>{t(conflictPairs.size === 0 ? "calendar.noConflicts" : conflictPairs.size === 1 ? "calendar.conflicts.one" : "calendar.conflicts.many", { count: conflictPairs.size })}</span></div>
        </section>
      </div>
      <footer className="page-footer"><span>{t("app.footer")}</span><span>{t(storage === "postgres" ? "app.footerPostgres" : term?.dataSource === "sample" ? "app.footerSample" : "app.footerRegistration")}</span></footer>
    </main>

    {selected && selectedSection && selectedCourse && <Modal title={selectedCourse.code} onClose={() => setSelectedId(null)}>
      <p className="text-stone-500 text-sm mb-5">{courseTitle(selectedCourse)}</p>
      <div className="detail-grid">
        <span>{t("section.label")}</span><strong>{sectionComponent(selectedSection)} · {selectedSection.code}</strong>
        <span>{t("section.delivery")}</span><strong>{t(`section.delivery.${selectedSection.deliveryMode}`)}</strong>
        <span>{t("section.instructors")}</span><strong>{selectedSection.instructors.map(name =>
          selectedSection.dataSource === "sample" && name === translate("en", "sample.instructor") ? t("sample.instructor") : name,
        ).join(t("common.comma")) || t("section.instructorsTba")}</strong>
        <span>{t("section.meetings")}</span><div>{selectedSection.meetings.length ? selectedSection.meetings.map(m => <p key={m.id}>
          {weekdays[m.dayOfWeek - 1]} {m.startTime}–{m.endTime}
          <small className="block text-stone-400">{selectedSection.dataSource === "sample" && m.location === translate("en", "sample.location") ? t("sample.location") : m.location ?? t("section.locationTba")}</small>
        </p>) : <p>{weekdayLabel(selectedSection)}</p>}</div>
      </div>
      <button className="secondary-button mt-5" onClick={() => setRequirementsCourse(selectedCourse)}>{t("course.viewRequirements")}</button>
      {link && <p className="text-xs leading-6 text-stone-500 bg-stone-50 rounded-xl p-4 mt-5">{t(link.mode === "SECTION" ? "workday.sectionNotice" : "workday.homeNotice")}</p>}
      {linkError && <p role="alert" className="text-sm text-red-700 mt-4">{formatError(linkError.value)}</p>}
      <div className="flex justify-between items-center gap-4 mt-6"><button className="remove-button" disabled={busy} onClick={() => schedule && void mutate(() => api.remove(schedule, selected.id))}>{t("section.remove")}</button>{link ? <a className="primary-button" href={link.url} target="_blank" rel="noopener noreferrer">{t("workday.open")} <Icon name="arrow" /></a> : <span className="text-xs text-stone-400">{t(linkError ? "workday.unavailable" : "workday.loading")}</span>}</div>
    </Modal>}
    {requirementsCourse && <RequirementsModal key={requirementsCourse.id} course={requirementsCourse} courseTitle={courseTitle(requirementsCourse)} onClose={() => setRequirementsCourse(null)} />}
  </div>;
}
