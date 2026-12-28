import Link from "next/link";
import type { ReactNode } from "react";
import { IconArrowRight } from "@/components/icons";
import { Reveal } from "@/components/motion/reveal";

// Each icon acts out what its row does when the row is hovered or focused (CSS in globals.css):
// the branch splits, the plug seats, the clock hand turns back, the pipe carries output, the
// shield's check draws. 24px grid, 1.75px stroke, same as the rest of the site.
const ICONS: Record<string, ReactNode> = {
  agents: (
    <svg viewBox="0 0 24 24" className="more-icon ic-agents" aria-hidden="true">
      <circle cx="6" cy="5" r="2" />
      <path d="M6 7v10" />
      <circle cx="6" cy="19" r="2" />
      <path className="ic-branch" d="M6 10c0 3 3 4 6 4h1" />
      <circle className="ic-tip" cx="16" cy="14" r="2" />
    </svg>
  ),
  mcp: (
    <svg viewBox="0 0 24 24" className="more-icon ic-mcp" aria-hidden="true">
      <path d="M3 12h4" />
      <g className="ic-plug">
        <rect x="7" y="8" width="5" height="8" rx="1.5" />
        <path d="M12 10.5h2M12 13.5h2" />
      </g>
      <rect x="16" y="7" width="5" height="10" rx="1.5" />
    </svg>
  ),
  sessions: (
    <svg viewBox="0 0 24 24" className="more-icon ic-sessions" aria-hidden="true">
      <path d="M4 12a8 8 0 1 0 2.3-5.6" />
      <path d="M4 4v3h3" />
      <path className="ic-hand" d="M12 8v4l2.5 1.5" />
    </svg>
  ),
  headless: (
    <svg viewBox="0 0 24 24" className="more-icon ic-headless" aria-hidden="true">
      <path d="m4 8 3 3-3 3" />
      <path className="ic-pipe" d="M10 14h10" />
      <path className="ic-pipe ic-pipe-2" d="M10 18h6" />
    </svg>
  ),
  private: (
    <svg viewBox="0 0 24 24" className="more-icon ic-private" aria-hidden="true">
      <path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6l-7-3Z" />
      <path className="ic-check" pathLength={1} d="m9 12 2.2 2.2L15 10" />
    </svg>
  ),
};

const ROWS = [
  {
    icon: "agents",
    title: "Sub-agents",
    text: "Hand off part of a task. Each sub-agent works in its own git worktree.",
    href: "/docs/sub-agents/",
  },
  {
    icon: "mcp",
    title: "MCP servers",
    text: "Plug in tools over MCP. Their output is marked as untrusted before the model reads it.",
    href: "/docs/mcp/",
  },
  {
    icon: "sessions",
    title: "Sessions",
    text: "Pick up an earlier chat with /resume, and search back through this one with /recall.",
    href: "/docs/sessions/",
  },
  {
    icon: "headless",
    title: "Scripts and CI",
    text: "rylow run works without the UI, with JSON events for your pipeline.",
    href: "/docs/headless/",
  },
  {
    icon: "private",
    title: "No account, no telemetry",
    text: "Nothing to sign up for, and no usage data is collected.",
    href: "/docs/security/",
  },
];

/**
 * "There when you need more": the deeper features as large two-tone lines (the name in ink, what
 * it does muted), one per row, each icon acting out its feature on hover. A change of scale after
 * the session stage: type carries this section, not another window.
 */
export function MoreSection() {
  return (
    <section aria-labelledby="more" className="pt-36 max-sm:pt-24">
      <h2 id="more" className="text-[13px] font-medium text-ink-3">
        There when you need more
      </h2>
      <ul className="mt-5 border-t border-line">
        {ROWS.map((r, i) => (
          <Reveal as="li" key={r.title} className="reveal border-b border-line" delay={i * 60}>
            <Link href={r.href} className="more-row group grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-start gap-x-4 py-7">
              <span className="mt-0.5 grid size-9 place-items-center text-ink-3 transition-colors duration-200 group-hover:text-ink">
                {ICONS[r.icon]}
              </span>
              <p className="more-line text-ink">
                {r.title}. <span className="text-ink-3 transition-colors duration-200 group-hover:text-ink-2">{r.text}</span>
              </p>
              <IconArrowRight size={18} className="mt-2 text-ink-3 transition-[color,transform] duration-200 group-hover:translate-x-0.5 group-hover:text-ink" />
            </Link>
          </Reveal>
        ))}
      </ul>
    </section>
  );
}
