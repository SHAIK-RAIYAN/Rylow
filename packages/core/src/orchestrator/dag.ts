import type { SubagentNode } from "./types.js";

/**
 * Validates dependencies and detects cycles in the subagent DAG.
 * Normative reference: MULTI_AGENT.md §6
 */
export function validateSubagentDag(nodes: SubagentNode[]): void {
  const nodeMap = new Map<string, SubagentNode>();
  for (const n of nodes) {
    nodeMap.set(n.id, n);
    nodeMap.set(n.specId, n);
  }

  // 1. Verify that all dependencies reference existing specs in the call
  for (const n of nodes) {
    for (const dep of n.dependsOn) {
      if (!nodeMap.has(dep)) {
        throw new Error(`Subagent '${n.specId}' depends on unknown subagent '${dep}'`);
      }
    }
  }

  // 2. Cycle detection using DFS with coloring (0 = unvisited, 1 = visiting, 2 = visited)
  const state = new Map<string, number>();
  const visitingPath: string[] = [];

  function dfs(nodeId: string): void {
    state.set(nodeId, 1);
    visitingPath.push(nodeId);

    const node = nodeMap.get(nodeId);
    if (node) {
      for (const dep of node.dependsOn) {
        const depNode = nodeMap.get(dep);
        if (!depNode) continue;
        const depState = state.get(depNode.id) ?? 0;
        if (depState === 1) {
          throw new Error(
            `Cyclic dependency detected in subagents DAG: ${visitingPath.join(" -> ")} -> ${depNode.specId}`,
          );
        }
        if (depState === 0) {
          dfs(depNode.id);
        }
      }
    }

    visitingPath.pop();
    state.set(nodeId, 2);
  }

  for (const n of nodes) {
    if ((state.get(n.id) ?? 0) === 0) {
      dfs(n.id);
    }
  }
}

/**
 * Checks if a pending node has all its dependencies satisfied.
 */
export function isNodeReady(node: SubagentNode, allNodesMap: Map<string, SubagentNode>): boolean {
  if (node.status !== "pending") return false;

  for (const depId of node.dependsOn) {
    const dep = allNodesMap.get(depId);
    if (!dep) return false;
    if (dep.status !== "completed") return false;
  }

  return true;
}

/**
 * Checks if a pending node should be skipped because a dependency failed or was cancelled.
 */
export function shouldSkipNode(
  node: SubagentNode,
  allNodesMap: Map<string, SubagentNode>,
): boolean {
  if (node.status !== "pending") return false;

  for (const depId of node.dependsOn) {
    const dep = allNodesMap.get(depId);
    if (
      dep &&
      (dep.status === "failed" ||
        dep.status === "cancelled" ||
        dep.status === "timeout" ||
        dep.status === "budget_exceeded" ||
        dep.status === "skipped")
    ) {
      return true;
    }
  }

  return false;
}
