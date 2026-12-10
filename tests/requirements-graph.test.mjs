import test from "node:test";
import assert from "node:assert/strict";
import { buildExpandableGraph, collapsePrerequisites, getDirectPrereqPaths } from "../web/requirementsGraph.ts";

const course = code => ({ type: "course", code });
const and = (...items) => ({ type: "and", items });
const or = (...items) => ({ type: "or", items });

function record(code, prerequisites = [], prereqExpr = null, exclusions = []) {
  return {
    code, subject: "", number: "", title: "", credits: null, description: null,
    prereqText: null, prereqExpr, prerequisites, exclusionText: null, exclusions, updatedAt: "",
  };
}

function state(...records) {
  const rootCode = records[0].code;
  return {
    rootCode, records: Object.fromEntries(records.map(record => [record.code, record])),
    expandedCodes: new Set([rootCode]), activePathByCode: {},
  };
}

test("an unopened branch shows only the root and direct prerequisites, even with a populated cache", () => {
  const graph = buildExpandableGraph(state(record("ROOT", ["A", "B"]), record("A", ["C"]), record("C")));
  assert.deepEqual(graph.nodes.map(node => [node.code, node.layer, node.isExpanded, node.canExpand]), [
    ["ROOT", 0, true, false], ["A", 1, false, true], ["B", 1, false, true],
  ]);
  assert.deepEqual(graph.edges.map(({ from, to }) => [from, to]), [["A", "ROOT"], ["B", "ROOT"]]);
  assert.ok(graph.nodes[0].y > graph.nodes[1].y);
});

test("expanding a direct prerequisite adds its upstream nodes and edges", () => {
  const input = state(record("ROOT", ["A", "B"]), record("A", ["C"]), record("B"), record("C"));
  input.expandedCodes.add("A");
  const graph = buildExpandableGraph(input);
  assert.deepEqual(graph.nodes.map(node => [node.code, node.layer, node.isExpanded, node.canExpand]), [
    ["ROOT", 0, true, false], ["A", 1, true, false], ["B", 1, false, false], ["C", 2, false, false],
  ]);
  assert.ok(graph.edges.some(({ from, to, role }) => from === "C" && to === "A" && role === "required"));
  assert.deepEqual(buildExpandableGraph(input), graph);
});

test("collapse removes orphaned expansion state and preserves shared expanded prerequisites", () => {
  const input = state(
    record("ROOT", ["A", "B"]), record("A", ["C", "D"]), record("B", ["C"]),
    record("C", ["E"]), record("D", ["F"]), record("E"), record("F"),
  );
  input.expandedCodes = new Set(["ROOT", "A", "B", "C", "D"]);
  const expandedCodes = collapsePrerequisites(input, "A");
  assert.deepEqual([...expandedCodes], ["ROOT", "B", "C"]);
  assert.deepEqual(buildExpandableGraph({ ...input, expandedCodes }).nodes.map(({ code }) => code), ["ROOT", "A", "B", "C", "E"]);
  assert.ok(input.expandedCodes.has("D"));

  const reopened = buildExpandableGraph({ ...input, expandedCodes: new Set([...expandedCodes, "A"]) });
  assert.ok(reopened.nodes.some(({ code, isExpanded }) => code === "D" && !isExpanded));
  assert.ok(!reopened.nodes.some(({ code }) => code === "F"));
});

test("an expanded cycle stops at its back edge and keeps one node per course", () => {
  const input = state(record("A", ["B"]), record("B", ["A", "C"]), record("C"));
  input.expandedCodes.add("B");
  const { nodes, edges } = buildExpandableGraph(input);
  assert.deepEqual(nodes.map(({ code, layer }) => [code, layer]), [["A", 0], ["B", 1], ["C", 2]]);
  assert.deepEqual(edges.map(({ from, to }) => [from, to]), [["B", "A"], ["C", "B"]]);
});

test("a compound top-level OR gives each branch its own selectable path", () => {
  const requirement = record("ROOT", ["A", "B", "C", "D"], or(course("A"), and(course("B"), course("C"), course("D"))));
  const input = state(requirement, record("A"), record("B"), record("C"), record("D"));
  const paths = getDirectPrereqPaths(requirement);
  assert.deepEqual(paths.map(({ title, required }) => [title, required]), [
    ["方案 1", ["A"]], ["方案 2", ["B", "C", "D"]],
  ]);
  const roles = () => buildExpandableGraph(input).nodes.slice(1).map(({ role }) => role);
  assert.deepEqual(roles(), ["required", "other-path", "other-path", "other-path"]);
  input.activePathByCode.ROOT = 1;
  assert.deepEqual(roles(), ["other-path", "required", "required", "required"]);
});

test("expanded courses track their selected path independently of the root", () => {
  const input = state(
    record("ROOT", ["A"]),
    record("A", ["B", "C", "D"], or(course("B"), and(course("C"), course("D")))),
  );
  input.expandedCodes.add("A");
  input.activePathByCode.A = 1;
  assert.deepEqual(buildExpandableGraph(input).edges.map(({ from, to, role }) => [from, to, role]), [
    ["A", "ROOT", "required"], ["B", "A", "other-path"], ["C", "A", "required"], ["D", "A", "required"],
  ]);
});

test("independent choices have separate group badges and exclusions have no prerequisite edges", () => {
  const requirement = record("ROOT", ["A", "B", "C", "D", "E"], and(
    course("A"), or(course("B"), course("C")), or(course("D"), course("E")),
  ), ["B", "X"]);
  assert.deepEqual(getDirectPrereqPaths(requirement).map(path => path.choiceGroups.map(({ id, label, courses }) => [id, label, courses])), [[
    ["A", "组A · 任选1", ["B", "C"]], ["B", "组B · 任选1", ["D", "E"]],
  ]]);
  const { nodes, edges } = buildExpandableGraph(state(requirement));
  assert.deepEqual(nodes.filter(node => node.role === "exclusion").map(({ code, canExpand }) => [code, canExpand]), [["B", false], ["X", false]]);
  assert.deepEqual(edges.map(({ from, role, groupId }) => [from, role, groupId]), [
    ["A", "required", undefined], ["B", "choice", "A"], ["C", "choice", "A"],
    ["D", "choice", "B"], ["E", "choice", "B"],
  ]);
});

test("a compound choice nested under AND stays in one path and displays its course combinations", () => {
  const requirement = record("ROOT", ["A", "B", "C", "D"], and(course("A"), or(and(course("B"), course("C")), course("D"))));
  const paths = getDirectPrereqPaths(requirement);
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0].required, ["A"]);
  assert.deepEqual(paths[0].choiceGroups[0].optionLabels, ["(B + C)", "D"]);
});
