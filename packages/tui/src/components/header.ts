import type { Line, StyledSpan } from "../renderer/interface.js";
import type { RenderCtx } from "./types.js";
import { lineWidth, truncateLine, truncateMiddle } from "./utils.js";

export interface HeaderProps {
  version: string;
  /** Working directory, already shortened (for example with "~"). */
  cwd: string;
  /** Current git branch; omitted outside a repository. */
  branch?: string | undefined;
}

/**
 * Shortens `cwd` for display: the home directory becomes "~" and Windows
 * backslashes stay as they are.
 */
export function shortenHome(cwd: string, home: string | undefined): string {
  if (!home) return cwd;
  const norm = (p: string) => p.replace(/[\\/]+$/, "");
  const h = norm(home);
  if (cwd === h) return "~";
  const sep = cwd.charAt(h.length);
  if (cwd.startsWith(h) && (sep === "/" || sep === "\\")) return `~${cwd.slice(h.length)}`;
  return cwd;
}

/**
 * The one-line session header committed once at startup:
 * `● rylow  v0.2.0  ·  ~/code/myapp  ·  main`. The directory is cut in the
 * middle when the line would be too wide; the branch is dropped last.
 */
export function renderHeader(props: HeaderProps, ctx: Pick<RenderCtx, "width">): Line {
  const total = Math.max(20, ctx.width) - 1;
  const dot = "  ·  ";
  const head: StyledSpan[] = [
    { text: " ● ", style: "accent" },
    { text: "rylow", style: "text" },
    { text: `  v${props.version}`, style: "text.subtle" },
  ];
  const branch: StyledSpan[] = props.branch
    ? [
        { text: dot, style: "text.subtle" },
        { text: props.branch, style: "status.segment.git" },
      ]
    : [];
  const fixed = lineWidth(head) + lineWidth(branch) + dot.length;
  const room = Math.max(8, total - fixed);
  const cwd: StyledSpan[] = [
    { text: dot, style: "text.subtle" },
    { text: truncateMiddle(props.cwd, room), style: "text.muted" },
  ];
  return truncateLine([...head, ...cwd, ...branch], total);
}
