import { diffStats } from "@rylow/tui";
import { contentText, describeRenderedText } from "./rendered-feedback.js";
export interface ToolResultCard {
  /** Short result text for the card header ("84 lines", "+3 −1", "exit 0"). */
  summary?: string | undefined;
  /** True when the summary reports a failure (nonzero exit, failed checks). */
  summaryIsError?: boolean | undefined;
  /** Unified diff for the card body (edit tools). */
  diff?: string | undefined;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The structured result a tool returned: its JSON `content`, or undefined when it is not JSON (or was cut). */
export function parseToolData(content: unknown): Record<string, unknown> | undefined {
  let text: string | undefined;
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    text = content
      .map((b) =>
        b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : "",
      )
      .join("");
  }
  if (!text?.startsWith("{")) return undefined;
  try {
    const data = JSON.parse(text);
    return data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Card header summary and body diff for a finished tool call, computed from
 * the structured data the tool returned. Anything the data does not support is
 * left out rather than guessed.
 */
export function describeToolResult(name: string, content: unknown): ToolResultCard {
  const d = parseToolData(content);
  if (!d) return describeRenderedText(name, contentText(content));
  const num = (k: string): number | undefined =>
    typeof d[k] === "number" ? (d[k] as number) : undefined;
  switch (name) {
    case "read_file": {
      const start = num("startLine");
      const end = num("endLine");
      if (start !== undefined && end !== undefined && end >= start) {
        return { summary: plural(end - start + 1, "line") };
      }
      const total = num("totalLines");
      return total !== undefined ? { summary: plural(total, "line") } : {};
    }
    case "read_many":
      return Array.isArray(d.files) ? { summary: plural(d.files.length, "file") } : {};
    case "list_dir": {
      const n = num("entries");
      return n !== undefined ? { summary: plural(n, "entry", "entries") } : {};
    }
    case "glob":
      return Array.isArray(d.matches)
        ? { summary: `${plural(d.matches.length, "match", "matches")}${d.truncated ? "+" : ""}` }
        : {};
    case "grep": {
      if (!Array.isArray(d.results)) return {};
      const items = d.results as Array<{ path?: string; line?: number; count?: number }>;
      const files = new Set(items.map((r) => r.path)).size;
      const more = d.truncated ? "+" : "";
      if (items.length === 0) return { summary: "no matches" };
      if (items.some((r) => r.line !== undefined)) {
        return {
          summary: `${plural(items.length, "match", "matches")}${more} in ${plural(files, "file")}`,
        };
      }
      if (items.some((r) => r.count !== undefined)) {
        const total = items.reduce((sum, r) => sum + (r.count ?? 0), 0);
        return {
          summary: `${plural(total, "match", "matches")}${more} in ${plural(files, "file")}`,
        };
      }
      return { summary: `${plural(items.length, "file")}${more}` };
    }
    case "edit_file": {
      const diff = typeof d.diff === "string" && d.diff ? d.diff : undefined;
      const stats = diff ? diffStats(diff) : undefined;
      return {
        ...(stats ? { summary: `+${stats.added} −${stats.removed}` } : {}),
        ...(diff ? { diff } : {}),
      };
    }
    case "apply_patch": {
      const diff = typeof d.diff === "string" && d.diff ? d.diff : undefined;
      const stats = diff ? diffStats(diff) : undefined;
      const files = Array.isArray(d.files) ? d.files.length : undefined;
      const where = files !== undefined && files > 1 ? ` in ${files} files` : "";
      return {
        ...(stats ? { summary: `+${stats.added} −${stats.removed}${where}` } : {}),
        ...(diff ? { diff } : {}),
      };
    }
    case "write_file": {
      const stat = d.diffStat as { added?: number; removed?: number } | undefined;
      const created = d.created === true;
      if (stat && typeof stat.added === "number") {
        return {
          summary: `${created ? "new file " : ""}+${stat.added} −${stat.removed ?? 0}`,
        };
      }
      return created ? { summary: "new file" } : {};
    }
    case "shell": {
      if (d.timedOut === true) return { summary: "timed out", summaryIsError: true };
      const code = d.exitCode;
      if (typeof code === "number") {
        return { summary: `exit ${code}`, ...(code !== 0 ? { summaryIsError: true } : {}) };
      }
      if (typeof d.signal === "string")
        return { summary: `signal ${d.signal}`, summaryIsError: true };
      return {};
    }
    case "ask_user": {
      // What the person chose, or that they skipped: the question itself is already on the card.
      if (d.status === "skipped") return { summary: "skipped" };
      const answers = Array.isArray(d.answers) ? d.answers.map(String) : [];
      if (answers.length === 0) return {};
      const joined = answers.join(", ").replace(/\s+/g, " ");
      return { summary: joined.length > 40 ? `${joined.slice(0, 39)}…` : joined };
    }
    case "update_settings": {
      const applied = Array.isArray(d.applied) ? d.applied.length : 0;
      return applied > 0 ? { summary: plural(applied, "change") } : {};
    }
    case "run_check": {
      const s = d.summary as { passed?: number; failed?: number; errors?: number } | undefined;
      if (typeof s?.failed === "number" && s.failed > 0) {
        return { summary: `${s.failed} failed`, summaryIsError: true };
      }
      if (typeof s?.passed === "number") return { summary: `${s.passed} passed` };
      if (typeof d.status === "string") {
        return { summary: d.status.replace(/_/g, " "), summaryIsError: d.status !== "passed" };
      }
      return {};
    }
    default:
      return {};
  }
}
