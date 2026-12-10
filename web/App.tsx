import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Course, Schedule, Section, Term, WorkdayLink } from "../src/models/index.js";
import { api, RequestError } from "./api.js";
import { addDays, dayEvents, localToday, minutes, monday } from "./calendar.js";
import { toggleSection } from "./selection.js";
import { AccountMenu } from "./AccountMenu.js";
import { RequirementsModal } from "./RequirementsModal.js";

const palette = ["#437562", "#677BB0", "#BD8550", "#9B6D9C", "#58858F"];
const componentNames = { LECTURE: "Lecture", LAB: "Lab", TUTORIAL: "Tutorial", SEMINAR: "Seminar", OTHER: "Other" };
const componentOrder: Section["component"][] = ["LECTURE", "LAB", "TUTORIAL", "SEMINAR", "OTHER"];
const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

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
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="details-modal" onCancel={onClose} onClick={event => { if (event.target === event.currentTarget) onClose(); }} aria-labelledby="details-title">
    <div className="flex items-center justify-between gap-4 mb-6"><h2 id="details-title" className="text-xl font-semibold">{title}</h2><button className="icon-button" onClick={onClose} aria-label="关闭详情"><Icon name="close" /></button></div>
    {children}
  </dialog>;
}

export function App() {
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
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [requirementsCourse, setRequirementsCourse] = useState<Course | null>(null);
  const [link, setLink] = useState<WorkdayLink | null>(null);
  const [linkError, setLinkError] = useState("");
  const [newPlan, setNewPlan] = useState(false);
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
  const message = (err: unknown) => err instanceof RequestError && err.code === "SESSION_REQUIRED"
    ? "会话已过期或服务已重启，请刷新页面重新开始。" : err instanceof Error ? err.message : "操作失败，请重试。";

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await api.session();
        const result = await api.terms();
        if (active) { setTerms(result); setTermId(result[0]?.id ?? ""); if (!result.length) setLoading(false); }
      } catch (err) { if (active) { setError(message(err)); setLoading(false); } }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!termId) return;
    let active = true;
    setLoading(true); setError(""); setSelectedId(null); setSearch("");
    (async () => {
      try {
        const [catalog, existing] = await Promise.all([api.courses(termId), api.schedules(termId)]);
        const allSections = (await Promise.all(catalog.map(course => api.sections(course.id, termId)))).flat();
        const saved = existing.length ? existing : [(await api.create("Plan A", termId)).data];
        if (!active) return;
        setCourses(catalog); setSections(allSections); setPlans(saved); setPlanId(saved[0]!.id);
        const currentTerm = terms.find(t => t.id === termId)!;
        const date = localToday(currentTerm.timezone);
        setWeek(monday(date >= currentTerm.startDate && date <= currentTerm.endDate ? date : currentTerm.startDate));
      } catch (err) { if (active) setError(message(err)); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [termId, terms]);

  useEffect(() => {
    setLink(null); setLinkError("");
    if (!selectedSection) return;
    let active = true;
    api.link(selectedSection.id).then(result => { if (active) setLink(result.data); })
      .catch(err => { if (active) setLinkError(message(err)); });
    return () => { active = false; };
  }, [selectedSection]);

  async function mutate(operation: () => Promise<{ data: Schedule }>) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const result = await operation();
      setPlans(current => current.map(p => p.id === result.data.id ? result.data : p));
    } catch (err) {
      setError(message(err));
      // A multi-request cleanup can partially succeed before a network failure.
      // Re-read on any error to keep checkmarks consistent with saved data.
      if (schedule) {
        try { const fresh = await api.get(schedule.id); setPlans(current => current.map(p => p.id === fresh.data.id ? fresh.data : p)); }
        catch { /* Preserve the original error. */ }
      }
    } finally { setBusy(false); }
  }

  async function createPlan() {
    if (!planName.trim() || !term || busy) return;
    setBusy(true); setError("");
    try {
      const result = await api.create(planName.trim(), term.id);
      setPlans(current => [...current, result.data]); setPlanId(result.data.id); setNewPlan(false); setPlanName("");
    } catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }

  const shownCourses = courses.filter(c => `${c.code} ${c.title}`.toLowerCase().includes(search.trim().toLowerCase()));
  const selectedSections = (schedule?.items ?? []).flatMap(item => { const s = sectionMap.get(item.sectionId); return s ? [s] : []; });
  const meetings = selectedSections.flatMap(s => s.meetings);
  const dayCount = meetings.some(m => m.dayOfWeek > 5) ? 7 : 5;
  const dates = week ? Array.from({ length: dayCount }, (_, i) => addDays(week, i)) : [];
  const startHour = Math.min(8, ...meetings.map(m => Math.floor(minutes(m.startTime) / 60)));
  const endHour = Math.max(18, ...meetings.map(m => Math.ceil(minutes(m.endTime) / 60)));
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);
  const scheduledCredits = [...new Set(selectedSections.map(s => s.courseId))].reduce((total, id) => total + (courseMap.get(id)?.credits ?? 0), 0);
  const conflictPairs = new Set(schedule?.conflicts.map(c => [...c.itemIds].sort().join(":")) ?? []);
  const noTime = schedule?.items.filter(item => sectionMap.get(item.sectionId)?.timeStatus !== "SCHEDULED") ?? [];
  const weekdayLabel = (section: Section) => section.timeStatus === "TBA" ? "时间待定" : section.timeStatus === "ASYNCHRONOUS" ? "异步课程" :
    `${[...new Set(section.meetings.map(m => weekdays[m.dayOfWeek - 1]))].join(" / ")} · ${section.meetings[0]?.startTime}–${section.meetings[0]?.endTime}`;

  return <div className="app-shell">
    <header className="site-header">
      <a href="/" className="brand"><span className="brand-mark"><Icon name="calendar" /></span><span>Timetable<span className="brand-dot">.</span></span></a>
      <span className="header-divider" /><span className="text-sm text-stone-500 hidden sm:block">给每一周，留一点从容</span>
      <div className="header-account"><span className="demo-badge hidden lg:flex"><span className="status-dot" />课程规划 · DEMO</span><AccountMenu /></div>
    </header>

    <main className="page-wrap">
      <div className="page-heading">
        <div><p className="eyebrow">YOUR WEEK, YOUR WAY</p><h1>我的课程表</h1><p className="text-sm text-stone-500 mt-2">搜索课程，试试不同组合，找到适合你的节奏。</p></div>
        <label className="term-control"><span>当前学期</span><select aria-label="当前学期" value={termId} disabled={loading || busy || !terms.length} onChange={e => { setPlans([]); setPlanId(""); setTermId(e.target.value); }}>
          {!terms.length && <option value="">{loading ? "正在加载…" : "暂无学期"}</option>}{terms.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>
      </div>

      {error && <div className="error-banner" role="alert"><span>{error}</span><button onClick={() => window.location.reload()} className="underline shrink-0">刷新重试</button></div>}

      <div className="workspace">
        <aside className="catalog-panel">
          <div className="px-6 pt-6 pb-5"><div className="flex items-center justify-between"><h2 className="font-semibold text-base">发现课程</h2><span className="counter">{courses.length}</span></div>
            <label className="search-box"><Icon name="search" /><input type="search" placeholder="搜索课程代码或名称" aria-label="搜索课程" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} disabled={loading} /></label>
            <div className="flex items-center justify-between text-xs text-stone-500 mt-4"><span>可选课程</span><span>{shownCourses.length} 门课程</span></div>
          </div>
          <div className="catalog-list">
            {loading ? <div className="empty-sidebar" role="status">正在加载课程…</div> : !shownCourses.length ? <div className="empty-sidebar">{courses.length ? "没有找到课程，换个关键词试试。" : "此学期暂无可选课程。"}</div> : shownCourses.map(course => <article className="course-card" key={course.id}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="course-code"><span className="course-dot" style={{ backgroundColor: colorFor(course.id) }} />{course.code}</h3>
                <span className="text-xs text-stone-500 ml-auto">{course.credits ?? "—"} 学分</span>
                <button className="requirements-entry" aria-label={`查看 ${course.code} 先修要求`}
                  onClick={event => { event.stopPropagation(); setRequirementsCourse(course); }}>查看先修</button>
              </div>
              <p className="text-xs text-stone-500 mt-2 mb-4">{course.title}</p>
              <div className="space-y-3">{componentOrder.map(component => {
                const group = sections.filter(s => s.courseId === course.id && s.component === component);
                if (!group.length) return null;
                const selectedCount = group.filter(s => schedule?.items.some(item => item.sectionId === s.id)).length;

                return <details className="section-group" key={component} open>
                  <summary className="section-group-heading">
                    <Icon name="chevron" />
                    <span>{componentNames[component]}</span>
                    <span className="section-group-count">{selectedCount ? `${selectedCount} 已选 / ` : ""}{group.length}</span>
                  </summary>
                  <div className="space-y-2 pt-2">{group.map(section => {
                    const added = schedule?.items.find(item => item.sectionId === section.id);

                    return <div className="section-row" key={section.id}>
                      <div className="min-w-0"><p className="section-title">{componentNames[section.component]} <span className="text-stone-400 mx-1">·</span> {section.code}</p><p className="section-time">{weekdayLabel(section)}</p></div>
                      <button className={`add-button ${added ? "is-added" : ""}`} disabled={loading || busy || !schedule}
                        aria-pressed={Boolean(added)} aria-label={`${added ? "移除" : "添加"} ${course.code} ${section.code}`}
                        title={added ? "取消勾选并移出课表" : "加入课表"}
                        onClick={() => schedule && void mutate(() => toggleSection(api, schedule, section, sectionMap, colorFor(course.id)))}>
                        <Icon name={added ? "check" : "plus"} />
                      </button>
                    </div>;
                  })}</div>
                </details>;
              })}</div>
            </article>)}
          </div>
          <div className="catalog-note"><span className="note-icon">i</span><p>当前为示例课程。点击右侧课程可查看详情，并前往 Workday 手动选课。</p></div>
        </aside>

        <section className="calendar-panel" aria-label="每周课程表">
          <div className="calendar-toolbar">
            <div className="flex items-center gap-3"><span className="plan-icon"><Icon name="calendar" /></span><select aria-label="课表方案" value={planId} disabled={loading || busy || !plans.length} onChange={e => { setPlanId(e.target.value); setSelectedId(null); }} className="plan-select">{!plans.length && <option value="">我的课表</option>}{plans.map(plan => <option key={plan.id} value={plan.id}>{plan.name}</option>)}</select></div>
            <div className="flex items-center gap-3"><span className="saved-status" role="status">{loading ? "加载中…" : busy ? "保存中…" : schedule ? "✓ 已保存" : ""}</span><button className="secondary-button" onClick={() => setNewPlan(!newPlan)} disabled={loading || busy || !term}><Icon name="plus" />新建方案</button></div>
          </div>
          {newPlan && <form className="new-plan-form" onSubmit={e => { e.preventDefault(); void createPlan(); }}><input aria-label="新方案名称" placeholder="给新方案起个名字" value={planName} onChange={e => setPlanName(e.target.value)} maxLength={80} autoFocus required /><button className="primary-button" disabled={busy || !planName.trim()}>创建</button><button type="button" className="icon-button" aria-label="取消新建" onClick={() => setNewPlan(false)}><Icon name="close" /></button></form>}
          <div className="week-toolbar"><div><h2 className="font-semibold">{week ? `${Number(week.slice(5, 7))}月${Number(week.slice(8))}日 — ${Number(addDays(week, dayCount - 1).slice(5, 7))}月${Number(addDays(week, dayCount - 1).slice(8))}日` : "每周安排"}</h2><p className="text-xs text-stone-400 mt-1">{term?.timezone ?? "每周视图"}</p></div>
            <div className="flex items-center gap-1"><button className="icon-button" disabled={!week || loading} aria-label="上一周" onClick={() => setWeek(addDays(week, -7))}><Icon name="chevron" className="rotate-180" /></button><button className="today-button" disabled={!term || loading} onClick={() => term && setWeek(monday(localToday(term.timezone)))}>本周</button><button className="icon-button" disabled={!week || loading} aria-label="下一周" onClick={() => setWeek(addDays(week, 7))}><Icon name="chevron" /></button></div>
          </div>

          <div className="calendar-scroll"><div className="calendar-grid" style={{ minWidth: dayCount === 7 ? 800 : 600 }}>
            <div className="calendar-days" style={{ gridTemplateColumns: `56px repeat(${dayCount}, minmax(0, 1fr))` }}><div className="time-heading">GMT{term ? new Intl.DateTimeFormat("en", { timeZone: term.timezone, timeZoneName: "shortOffset" }).formatToParts(new Date(`${week || today}T12:00:00Z`)).find(p => p.type === "timeZoneName")?.value.replace("GMT", "") : ""}</div>{dates.map((date, index) => <div className={`day-heading ${date === today ? "is-today" : ""}`} key={date}><span>{weekdays[index]}</span><strong>{Number(date.slice(8))}</strong></div>)}</div>
            <div className="calendar-body" style={{ gridTemplateColumns: `56px repeat(${dayCount}, minmax(0, 1fr))`, height: hours.length * 64 }}>
              <div className="time-axis">{hours.map(hour => <span key={hour} style={{ top: (hour - startHour) * 64 }}>{String(hour).padStart(2, "0")}:00</span>)}</div>
              {dates.map(date => <div className={`day-column ${date === today ? "today-column" : ""}`} key={date}>
                {dayEvents(date, schedule, sectionMap, courseMap).map(event => {
                  const conflict = schedule?.conflicts.some(c => c.itemIds.includes(event.item.id) && c.dates.includes(date));
                  return <button key={`${event.item.id}-${event.meeting.id}`} className={`calendar-event ${conflict ? "has-conflict" : ""}`} aria-label={`查看 ${event.course.code} ${event.section.code} ${event.meeting.startTime}–${event.meeting.endTime}`} onClick={() => setSelectedId(event.item.id)} style={{
                    top: (event.start - startHour * 60) / 60 * 64 + 2, height: Math.max(20, (event.end - event.start) / 60 * 64 - 4),
                    left: `calc(${event.lane / event.lanes * 100}% + 4px)`, width: `calc(${100 / event.lanes}% - 8px)`,
                    background: `${event.item.color}18`, color: event.item.color, borderLeftColor: event.item.color,
                  }}><strong>{event.course.code}</strong><span>{componentNames[event.section.component]} · {event.section.code}{conflict ? " · 冲突" : ""}</span><small>{event.meeting.startTime}–{event.meeting.endTime}</small></button>;
                })}
              </div>)}
              {!schedule?.items.length && !loading && <div className="empty-calendar"><span className="empty-calendar-icon"><Icon name="calendar" /></span><h3>为这一周，添加第一门课</h3><p>从左侧选择一个 Section，课程就会显示在这里。</p></div>}
              {loading && <div className="calendar-loading" role="status">正在准备你的课表…</div>}
            </div>
          </div></div>

          {noTime.length > 0 && <div className="unscheduled"><span>未排定时间</span>{noTime.map(item => { const s = sectionMap.get(item.sectionId)!; return <button key={item.id} onClick={() => setSelectedId(item.id)}>{courseMap.get(s.courseId)?.code} · {s.code} <span>{s.timeStatus === "TBA" ? "时间待定" : "异步"}</span></button>; })}</div>}
          <div className="calendar-footer"><div className="flex gap-5"><span><b>{schedule?.items.length ?? 0}</b> 个班次</span><span><b>{scheduledCredits}</b> 学分</span></div><span className={conflictPairs.size ? "conflict-label" : "text-stone-400"}>{conflictPairs.size ? `${conflictPairs.size} 组时间冲突` : "暂无已知时间冲突"}</span></div>
        </section>
      </div>
      <footer className="page-footer"><span>慢慢规划，找到属于你的节奏。</span><span>示例数据 · 课表暂存于服务器内存 · 尚未完成正式选课</span></footer>
    </main>

    {selected && selectedSection && selectedCourse && <Modal title={selectedCourse.code} onClose={() => setSelectedId(null)}>
      <p className="text-stone-500 text-sm mb-5">{selectedCourse.title}</p>
      <div className="detail-grid"><span>班次</span><strong>{componentNames[selectedSection.component]} · {selectedSection.code}</strong><span>教师</span><strong>{selectedSection.instructors.join(", ") || "待公布"}</strong><span>上课安排</span><div>{selectedSection.meetings.length ? selectedSection.meetings.map(m => <p key={m.id}>{weekdays[m.dayOfWeek - 1]} {m.startTime}–{m.endTime}<small className="block text-stone-400">{m.location ?? "地点待定"}</small></p>) : <p>{weekdayLabel(selectedSection)}</p>}</div></div>
      <button className="secondary-button mt-5" onClick={() => setRequirementsCourse(selectedCourse)}>查看先修要求</button>
      {link && <p className="text-xs leading-6 text-stone-500 bg-stone-50 rounded-xl p-4 mt-5">{link.message}</p>}
      {linkError && <p role="alert" className="text-sm text-red-700 mt-4">{linkError}</p>}
      <div className="flex justify-between items-center gap-4 mt-6"><button className="remove-button" disabled={busy} onClick={() => schedule && void mutate(() => api.remove(schedule, selected.id))}>移出课表</button>{link ? <a className="primary-button" href={link.url} target="_blank" rel="noopener noreferrer">Open in Workday <Icon name="arrow" /></a> : <span className="text-xs text-stone-400">{linkError ? "链接暂不可用" : "正在获取链接…"}</span>}</div>
    </Modal>}
    {requirementsCourse && <RequirementsModal key={requirementsCourse.id} course={requirementsCourse} onClose={() => setRequirementsCourse(null)} />}
  </div>;
}
