import type { CourseRequirement, PrereqExpr } from "../src/models/index.js";

export interface ChoiceGroup {
  id: string;
  label: string;
  courses: string[];
  optionLabels: string[];
}

export interface PrereqPath {
  index: number;
  title: string;
  summary: string;
  required: string[];
  choiceGroups: ChoiceGroup[];
}

export interface ExpandableGraphState {
  rootCode: string;
  records: Record<string, CourseRequirement>;
  expandedCodes: ReadonlySet<string>;
  activePathByCode: Record<string, number>;
}

type PrereqRole =
  | { role: "required" | "other-path" }
  | { role: "choice"; choiceGroup: Pick<ChoiceGroup, "id" | "label"> };

export type RequirementEdge = { from: string; to: string; groupId?: string } & PrereqRole;

export type RequirementNode = {
  code: string;
  layer: number;
  x: number;
  y: number;
  isRoot: boolean;
  isExpanded: boolean;
  canExpand: boolean;
} & (PrereqRole | { role: "root" | "exclusion" });

export const cardWidth = 154;
export const cardHeight = 70;
const columnPitch = 176;
const layerPitch = 112;
const padding = 22;

function references(expression: PrereqExpr): string[] {
  return expression.type === "course" ? [expression.code] : expression.items.flatMap(references);
}

function expressionLabel(expression: PrereqExpr): string {
  if (expression.type === "course") return expression.code;
  return `(${expression.items.map(expressionLabel).join(expression.type === "and" ? " + " : " / ")})`;
}

function groupId(index: number): string {
  const letter = String.fromCharCode(65 + index % 26);
  return index < 26 ? letter : groupId(Math.floor(index / 26) - 1) + letter;
}

export function getDirectPrereqPaths(requirement: CourseRequirement): PrereqPath[] {
  const { prereqExpr, prerequisites } = requirement;
  const branches = prereqExpr?.type === "or" && prereqExpr.items.some(item => item.type === "and")
    ? prereqExpr.items : [prereqExpr];
  const described = new Set(prereqExpr ? references(prereqExpr) : []);
  const fallback = prerequisites.filter(code => !described.has(code));

  return branches.map((branch, index) => {
    const required = new Set(fallback);
    const choices: PrereqExpr[][] = [];
    function collect(expression: PrereqExpr) {
      if (expression.type === "course") required.add(expression.code);
      else if (expression.type === "or") choices.push(expression.items);
      else expression.items.forEach(collect);
    }
    if (branch) collect(branch);

    const choiceGroups: ChoiceGroup[] = [];
    const seen = new Set<string>();
    for (const options of choices) {
      // An option already satisfied by the required courses makes the group redundant.
      if (options.some(option => option.type === "course" && required.has(option.code))) continue;
      const optionLabels = [...new Set(options.map(expressionLabel))];
      const key = JSON.stringify([...optionLabels].sort());
      if (!optionLabels.length || seen.has(key)) continue;
      seen.add(key);
      const id = groupId(choiceGroups.length);
      choiceGroups.push({
        id, label: `组${id} · 任选1`, courses: [...new Set(options.flatMap(references))], optionLabels,
      });
    }
    const summary = [...required, ...choiceGroups.map(group => `任选1 (${group.optionLabels.join(" / ")})`)];
    return { index, title: `方案 ${index + 1}`, summary: summary.join(" + ") || "无需前置先修课", required: [...required], choiceGroups };
  });
}

function pathRoles(requirement: CourseRequirement, activeIndex: number): Map<string, PrereqRole> {
  const paths = getDirectPrereqPaths(requirement);
  const active = paths[activeIndex] ?? paths[0];
  const roles = new Map<string, PrereqRole>();
  for (const path of paths) {
    if (path === active) continue;
    for (const code of [...path.required, ...path.choiceGroups.flatMap(group => group.courses)]) {
      roles.set(code, { role: "other-path" });
    }
  }
  for (const { id, label, courses } of active?.choiceGroups ?? []) {
    for (const code of courses) {
      if (roles.get(code)?.role !== "choice") roles.set(code, { role: "choice", choiceGroup: { id, label } });
    }
  }
  for (const code of active?.required ?? []) roles.set(code, { role: "required" });
  return roles;
}

export function buildExpandableGraph({ rootCode, records, expandedCodes, activePathByCode }: ExpandableGraphState) {
  const upstream = new Map<string, RequirementEdge[]>();
  const visiting = new Set<string>();
  const ordered: string[] = [];

  function visit(code: string) {
    if (upstream.has(code)) return;
    const edges: RequirementEdge[] = [];
    upstream.set(code, edges);
    visiting.add(code);
    const requirement = records[code];
    if (requirement && expandedCodes.has(code)) {
      const roles = pathRoles(requirement, activePathByCode[code] ?? 0);
      for (const prereq of [...roles.keys()].sort()) {
        if (visiting.has(prereq)) continue;
        visit(prereq);
        const role = roles.get(prereq)!;
        edges.push({ from: prereq, to: code, ...role, ...(role.role === "choice" && { groupId: role.choiceGroup.id }) });
      }
    }
    visiting.delete(code);
    ordered.push(code);
  }
  visit(rootCode);

  // Give shared prerequisites enough room to sit above every course they lead to.
  const depths = new Map([[rootCode, 0]]);
  const roles = new Map<string, PrereqRole>();
  const rank = { "other-path": 0, choice: 1, required: 2 };
  const edges: RequirementEdge[] = [];
  for (const code of ordered.reverse()) {
    const depth = depths.get(code) ?? 0;
    for (const edge of upstream.get(code) ?? []) {
      edges.push(edge);
      depths.set(edge.from, Math.max(depths.get(edge.from) ?? 0, depth + 1));
      const existing = roles.get(edge.from);
      if (!existing || rank[edge.role] > rank[existing.role]) {
        roles.set(edge.from, edge.role === "choice" ? { role: "choice", choiceGroup: edge.choiceGroup } : { role: edge.role });
      }
    }
  }

  const rows: string[][] = [];
  for (const [code, layer] of depths) (rows[layer] ??= []).push(code);
  const exclusionCodes = [...new Set(records[rootCode]?.exclusions)].filter(code => code !== rootCode).sort();
  const width = 2 * padding + cardWidth + (Math.max(...rows.map(row => row.length)) - 1) * columnPitch;
  const height = 2 * padding + cardHeight + (rows.length - 1) * layerPitch;
  const nodes: RequirementNode[] = rows.flatMap((row, layer) => row.sort().map((code, column) => {
    const record = records[code];
    const isExpanded = expandedCodes.has(code);
    return {
      ...(roles.get(code) ?? { role: "root" }), code, layer,
      x: (width - cardWidth - (row.length - 1) * columnPitch) / 2 + column * columnPitch,
      y: padding + (rows.length - 1 - layer) * layerPitch,
      isRoot: code === rootCode, isExpanded, canExpand: !isExpanded && (!record || record.prerequisites.length > 0),
    };
  }));
  nodes.push(...exclusionCodes.map((code, column): RequirementNode => ({
    code, role: "exclusion", layer: -1, x: padding + column * columnPitch, y: height,
    isRoot: false, isExpanded: false, canExpand: false,
  })));
  return { nodes, edges, width, height };
}

export function collapsePrerequisites(state: ExpandableGraphState, code: string): ReadonlySet<string> {
  if (code === state.rootCode) return state.expandedCodes;
  const expandedCodes = new Set(state.expandedCodes);
  expandedCodes.delete(code);
  const { nodes } = buildExpandableGraph({ ...state, expandedCodes });
  return new Set(nodes.filter(node => node.isExpanded).map(node => node.code));
}
