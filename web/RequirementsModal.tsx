import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Course, CourseRequirement } from "../src/models/index.js";
import { getCourseRequirement } from "./api.js";
import { LanguageSwitcher, useI18n } from "./I18nContext.js";
import { buildExpandableGraph, cardHeight, cardWidth, collapsePrerequisites, getDirectPrereqPaths } from "./requirementsGraph.js";
import type { ExpandableGraphState, RequirementNode } from "./requirementsGraph.js";

type LoadStatus = "loading" | "missing" | { error: unknown };
type CourseMenu = { node: RequirementNode; x: number; y: number; trigger: HTMLButtonElement | null };

const badgeKeys = { root: "prereq.root", required: "prereq.required", "other-path": "prereq.otherPath", exclusion: "prereq.exclusion" } as const;

function CourseBadge({ node }: { node: RequirementNode }) {
  const { t } = useI18n();
  return <span className={`requirement-badge is-${node.role}`} data-group={node.role === "choice" ? node.choiceGroup.id : undefined}>
    {node.role === "choice" ? t("prereq.choiceGroup", { group: node.choiceGroup.id }) : t(badgeKeys[node.role])}
  </span>;
}

function RequirementStatus({ status, onRetry }: { status: LoadStatus | undefined; onRetry: () => void }) {
  const { t, formatError } = useI18n();
  if (status === "loading") return <p className="requirement-status" role="status">{t("prereq.load")}</p>;
  if (status === "missing") return <p className="requirement-status" role="status">{t("prereq.missing")}</p>;
  if (status) return <div className="requirement-status" role="alert">
    <p>{formatError(status.error, "prereq.failed")}</p><button className="secondary-button" onClick={onRetry}>{t("common.retry")}</button>
  </div>;
  return null;
}

export function RequirementsModal({ course, courseTitle, onClose }: { course: Course; courseTitle: string; onClose: () => void }) {
  const { locale, t } = useI18n();
  const [graphState, setGraphState] = useState<ExpandableGraphState>(() => ({
    rootCode: course.code, records: {}, expandedCodes: new Set([course.code]), activePathByCode: {},
  }));
  const [selectedCode, setSelectedCode] = useState(course.code);
  const [statuses, setStatuses] = useState<Record<string, LoadStatus>>({ [course.code]: "loading" });
  const [noticeCourse, setNoticeCourse] = useState("");
  const [menu, setMenu] = useState<CourseMenu | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const menuElement = useRef<HTMLDivElement>(null);
  const requests = useRef(new Map<string, Promise<CourseRequirement | null>>());
  const rootVersion = useRef(0);
  const titleId = useId();
  const arrowId = useId();

  const { rootCode, records, activePathByCode } = graphState;
  const root = records[rootCode];
  const rootTitle = root?.title || (course.code === rootCode ? courseTitle : "");
  const graph = useMemo(() => buildExpandableGraph(graphState), [graphState]);
  const treeNodes = graph.nodes.filter(node => node.role !== "exclusion");
  const exclusions = graph.nodes.filter(node => node.role === "exclusion");
  const positions = new Map(treeNodes.map(node => [node.code, node]));
  const focusedCode = graph.nodes.some(node => node.code === selectedCode) ? selectedCode : rootCode;
  const focused = records[focusedCode];
  const paths = focused ? getDirectPrereqPaths(focused) : [];
  const activePath = paths[activePathByCode[focusedCode] ?? 0] ?? paths[0];

  const loadRequirement = useCallback((code: string): Promise<CourseRequirement | null> => {
    const pending = requests.current.get(code);
    if (pending) return pending;
    setStatuses(current => ({ ...current, [code]: "loading" }));
    const request = getCourseRequirement(code).then(detail => {
      if (!detail) {
        setStatuses(current => ({ ...current, [code]: "missing" }));
        return null;
      }
      setGraphState(current => ({
        ...current,
        records: { ...current.records, ...detail.related, [detail.requirement.code]: detail.requirement, [code]: detail.requirement },
      }));
      setStatuses(current => {
        const next = { ...current };
        delete next[code];
        return next;
      });
      return detail.requirement;
    }).catch((error: unknown) => {
      setStatuses(current => ({ ...current, [code]: { error } }));
      return null;
    }).finally(() => requests.current.delete(code));
    requests.current.set(code, request);
    return request;
  }, []);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => { void loadRequirement(course.code); }, [course.code, loadRequirement]);

  useLayoutEffect(() => {
    const viewport = canvas.current;
    if (viewport) {
      viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2;
      viewport.scrollTop = viewport.scrollHeight;
    }
  }, [root]);

  useLayoutEffect(() => {
    if (!menu || !menuElement.current) return;
    const element = menuElement.current;
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    element.style.left = `${Math.max(8, Math.min(menu.x, width - element.offsetWidth - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(menu.y, height - element.offsetHeight - 8))}px`;
    element.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [menu, locale]);

  function inspect(code: string) {
    setNoticeCourse("");
    setSelectedCode(code);
    if (!records[code] && !statuses[code]) void loadRequirement(code);
  }

  async function toggleUpstream(node: RequirementNode) {
    setNoticeCourse("");
    if (node.isExpanded) {
      const expanded = collapsePrerequisites(graphState, node.code);
      setSelectedCode(node.code);
      setGraphState(current => ({ ...current, expandedCodes: expanded }));
      return;
    }
    const version = rootVersion.current;
    const record = records[node.code] ?? await loadRequirement(node.code);
    if (!record || rootVersion.current !== version) return;
    if (!record.prerequisites.length) {
      setNoticeCourse(node.code);
      return;
    }
    setGraphState(current => {
      const visible = buildExpandableGraph(current).nodes.some(candidate => candidate.code === node.code && candidate.role !== "exclusion");
      return visible ? { ...current, expandedCodes: new Set([...current.expandedCodes, node.code]) } : current;
    });
  }

  function reroot(code: string) {
    rootVersion.current += 1;
    setNoticeCourse("");
    setSelectedCode(code);
    setGraphState(current => ({ ...current, rootCode: code, expandedCodes: new Set([code]), activePathByCode: {} }));
    if (!records[code]) void loadRequirement(code);
  }

  function dismissMenu() {
    menu?.trigger?.focus({ preventScroll: true });
    setMenu(null);
  }

  return <dialog ref={dialog} className="requirements-modal" aria-labelledby={titleId}
    onCancel={event => {
      event.preventDefault();
      if (menu) dismissMenu();
      else onClose();
    }}
    onPointerDown={event => {
      if (menu && !menuElement.current?.contains(event.target as Node)) setMenu(null);
    }}
    onClick={event => {
      if (event.target === event.currentTarget) {
        if (menu) dismissMenu();
        else onClose();
      }
    }}>
    <div className="requirements-content">
      <header className="requirements-header">
        <div className="requirements-heading">
          <div><h2 id={titleId}>{t("prereq.title", { course: rootCode })}</h2>{rootTitle && <p>{rootTitle}</p>}</div>
          <div className="flex items-center gap-2"><LanguageSwitcher /><button className="icon-button" aria-label={t("prereq.close")} onClick={onClose}>×</button></div>
        </div>
        <div className="requirements-legend" aria-label={t("prereq.legend")}>
          <span className="requirement-badge is-root">{t("prereq.root")}</span>
          <span className="requirement-badge is-required">{t("prereq.required")}</span>
          <span className="requirement-badge is-choice">{t("prereq.choiceGroup", { group: "A/B" })}</span>
          <span className="requirement-badge is-exclusion">{t("prereq.exclusion")}</span>
        </div>
        <p className="requirements-hint">{t("prereq.hint")}</p>
      </header>

      {!root ? <RequirementStatus status={statuses[rootCode]} onRetry={() => void loadRequirement(rootCode)} /> : <div className="requirements-body">
        <div className="requirements-tree">
          {noticeCourse && <p className="requirements-inline" role="status">{t("prereq.noCourseRequirements", { course: noticeCourse })}</p>}
          {!root.prerequisites.length && <p className="requirements-inline">{t("prereq.noCourseRequirements", { course: rootCode })}</p>}
          <div className="requirements-viewport" ref={canvas} tabIndex={0} aria-label={t("prereq.graph")}>
            <div className="requirements-canvas" style={{ width: graph.width, height: graph.height }}>
              <svg width={graph.width} height={graph.height} aria-hidden="true">
                <defs><marker id={arrowId} markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto">
                  <path d="M 0 0 L 6 3 L 0 6 Z" fill="context-stroke" />
                </marker></defs>
                {graph.edges.map(({ from, to, role }) => {
                  const source = positions.get(from)!;
                  const target = positions.get(to)!;
                  const startX = source.x + cardWidth / 2;
                  const startY = source.y + cardHeight;
                  const endX = target.x + cardWidth / 2;
                  const endY = target.y - 3;
                  const bend = (startY + endY) / 2;
                  return <path key={`${from}→${to}`} className={`requirement-edge is-${role}`}
                    d={`M ${startX} ${startY} C ${startX} ${bend}, ${endX} ${bend}, ${endX} ${endY}`} markerEnd={`url(#${arrowId})`} />;
                })}
              </svg>
              {treeNodes.map(node => {
                const status = statuses[node.code];
                const waiting = status === "loading";
                const expandable = !node.isRoot && (node.isExpanded || (node.canExpand && status !== "missing"));
                return <div key={node.code} className={`requirement-card is-${node.role}`} data-selected={focusedCode === node.code}
                  style={{ left: node.x, top: node.y, width: cardWidth, height: cardHeight }}
                  onContextMenu={event => {
                    if (node.isRoot) return;
                    event.preventDefault();
                    const trigger = event.currentTarget.querySelector("button");
                    const bounds = event.currentTarget.getBoundingClientRect();
                    setMenu({ node, trigger, x: event.clientX || bounds.left, y: event.clientY || bounds.bottom });
                  }}>
                  <button className="requirement-card-select" aria-pressed={focusedCode === node.code} onClick={() => inspect(node.code)}>
                    <strong>{node.code}</strong><CourseBadge node={node} />
                  </button>
                  {expandable && <button className="requirement-toggle" aria-expanded={node.isExpanded} disabled={waiting}
                    aria-label={t(node.isExpanded ? "prereq.collapseFor" : "prereq.expandFor", { course: node.code })}
                    onClick={() => { setSelectedCode(node.code); void toggleUpstream(node); }}>
                    {waiting ? "…" : node.isExpanded ? "−" : "+"}
                  </button>}
                </div>;
              })}
            </div>
          </div>
          {exclusions.length > 0 && <section className="requirements-exclusions" aria-label={t("prereq.exclusions")}>
            <p><strong>{t("prereq.exclusions")}</strong> {t("prereq.exclusionsFor", { course: rootCode })}</p>
            <div>{exclusions.map(node => <button key={node.code} aria-pressed={focusedCode === node.code} onClick={() => inspect(node.code)}>
              <strong>{node.code}</strong><CourseBadge node={node} />
            </button>)}</div>
          </section>}
        </div>

        <section className="requirements-inspector" aria-label={t("prereq.details")}>
          <h3>{focusedCode}</h3>
          {focused?.title && <p>{focused.title}</p>}
          {focused?.credits != null && <p>{t("common.credits", { count: focused.credits })}</p>}
          {!focused && <RequirementStatus status={statuses[focusedCode]} onRetry={() => void loadRequirement(focusedCode)} />}
          {paths.length > 1 && <div className="requirements-paths" role="group" aria-label={t("prereq.pathsFor", { course: focusedCode })}>
            {paths.map(path => <button key={path.index} aria-pressed={activePath?.index === path.index}
              onClick={() => setGraphState(current => ({
                ...current, activePathByCode: { ...current.activePathByCode, [focusedCode]: path.index },
              }))}>
              <strong>{t("prereq.path", { path: path.index + 1 })}</strong><span>{[...path.required, ...path.choiceGroups.map(group =>
                t("prereq.choiceSummary", { options: group.optionLabels.join(" / ") }),
              )].join(" + ") || t("prereq.noRequirements")}</span>
            </button>)}
          </div>}
          {activePath && <div className="requirements-breakdown">
            <h4>{t("prereq.breakdown")}</h4>
            {activePath.required.length > 0 && <p><span className="requirement-badge is-required">{t("prereq.required")}</span> {activePath.required.join(t("common.comma"))}</p>}
            {activePath.choiceGroups.map(group => <p key={group.id}>
              <span className="requirement-badge is-choice" data-group={group.id}>{t("prereq.choiceGroup", { group: group.id })}</span> {group.optionLabels.join(" / ")}
            </p>)}
            {!activePath.required.length && !activePath.choiceGroups.length && <p>{t("prereq.noRequirements")}</p>}
          </div>}
          {focused && (focused.exclusions.length > 0 || focused.exclusionText) && <div className="requirements-breakdown">
            <h4>{t("prereq.exclusionsDetail")}</h4>
            {focused.exclusions.length > 0 && <p>{focused.exclusions.join(t("common.comma"))}</p>}
            {focused.exclusionText && <p>{focused.exclusionText}</p>}
          </div>}
          {focused?.prereqText && <div className="requirements-breakdown"><h4>{t("prereq.calendarText")}</h4><p>{focused.prereqText}</p></div>}
          {focused?.description && <div className="requirements-breakdown"><h4>{t("prereq.description")}</h4><p>{focused.description}</p></div>}
        </section>
      </div>}
    </div>
    {menu && <div ref={menuElement} className="requirements-menu" role="group" aria-label={t("prereq.actionsFor", { course: menu.node.code })}>
      <button disabled={statuses[menu.node.code] === "loading"} onClick={() => {
        dismissMenu();
        setSelectedCode(menu.node.code);
        void toggleUpstream(menu.node);
      }}>{t(menu.node.isExpanded ? "prereq.collapse" : "prereq.expand")}</button>
      <button onClick={() => { dismissMenu(); reroot(menu.node.code); }}>{t("prereq.focus")}</button>
    </div>}
  </dialog>;
}
