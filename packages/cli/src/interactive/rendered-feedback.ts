/**
 * Card summaries for tools that render plain text for the model (a ToolContract render())
 * instead of JSON: read_file, read_many, glob, grep and shell. The one-line header of the
 * text carries what the card needs.
 */
import type { ToolResultCard } from "./tool-feedback.js";

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) =>
        b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : "",
      )
      .join("");
  }
  return "";
}

export function describeRenderedText(name: string, text: string): ToolResultCard {
  const lines = text.split(/\r?\n/);
  const first = lines[0] ?? "";
  switch (name) {
    case "read_file": {
      const m = /lines (\d+)-(\d+) of \d+/.exec(first);
      return m ? { summary: plural(Number(m[2]) - Number(m[1]) + 1, "line") } : {};
    }
    case "read_many": {
      const n = lines.filter((l) => l.startsWith("--- ")).length;
      return n > 0 ? { summary: plural(n, "file") } : {};
    }
    case "glob": {
      const m = /^(\d+) file\(s\)/.exec(first);
      if (!m) return {};
      const more = first.includes("truncated") ? "+" : "";
      return { summary: `${plural(Number(m[1]), "match", "matches")}${more}` };
    }
    case "grep": {
      const m = /^(\d+) result\(s\)/.exec(first);
      if (!m) return {};
      const total = Number(m[1]);
      if (total === 0) return { summary: "no matches" };
      const more = first.includes("truncated") ? "+" : "";
      const rows = lines.slice(1);
      const hits = rows.filter((r) => /^.+?:\d+: /.test(r));
      const counts = rows.flatMap((r) => {
        const c = /^.+: (\d+)$/.exec(r);
        return c ? [Number(c[1])] : [];
      });
      const files = new Set(rows.map((r) => r.split(/:\d+: |: \d+$/, 1)[0])).size;
      if (hits.length > 0) {
        return {
          summary: `${plural(total, "match", "matches")}${more} in ${plural(files, "file")}`,
        };
      }
      if (counts.length > 0) {
        const sum = counts.reduce((acc, n) => acc + n, 0);
        return { summary: `${plural(sum, "match", "matches")}${more} in ${plural(files, "file")}` };
      }
      return { summary: `${plural(total, "file")}${more}` };
    }
    case "shell": {
      if (first.startsWith("timed out")) return { summary: "timed out", summaryIsError: true };
      const m = /^exit (-?\d+)/.exec(first);
      if (m) {
        const code = Number(m[1]);
        return { summary: `exit ${code}`, ...(code !== 0 ? { summaryIsError: true } : {}) };
      }
      const sig = /^stopped \((\w+)\)/.exec(first);
      if (sig) return { summary: `signal ${sig[1]}`, summaryIsError: true };
      if (first.startsWith("started in background")) return { summary: "in background" };
      return {};
    }
    default:
      return {};
  }
}
