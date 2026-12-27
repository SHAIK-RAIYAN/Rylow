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
 * Shortens `cwd` for display: the home directory becomes "~". Windows paths
 * (a drive letter or backslashes) compare without regard to case or to the
 * kind of separator, so `c:/users/me/app` still shortens against `C:\Users\me`;
 * the rest of the path stays as it was written.
 */
export function shortenHome(cwd: string, home: string | undefined): string {
  if (!home) return cwd;
  const windows = /^[A-Za-z]:/.test(home) || /^[A-Za-z]:/.test(cwd) || home.includes("\\");
  const trim = (p: string) => p.replace(/[\\/]+$/, "");
  const norm = (p: string) => (windows ? trim(p).replace(/\\/g, "/").toLowerCase() : trim(p));
  const h = norm(home);
  if (!h) return cwd;
  const c = norm(cwd);
  if (c === h) return "~";
  // A drive-relative prefix of the same length: only case and separators can differ.
  if (c.startsWith(`${h}/`)) return `~${cwd.slice(trim(home).length)}`;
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
