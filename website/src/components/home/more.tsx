"use client";

import { motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { IconArrowRight } from "@/components/icons";
import { Reveal, Words } from "@/components/motion/reveal";

// Each diagram explains one feature with facts from the docs (guide/*.md); they are drawings of
// how it works, not screens. Strokes draw in when a diagram becomes active (CSS in globals.css).
const W = 520;
const H = 300;

function Agents() {
  const branch = (y: number) => `M118 150 C 158 150, 168 ${y}, 208 ${y} L 332 ${y} C 372 ${y}, 382 150, 422 150`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="dg" aria-hidden="true">
      <path d="M40 150 H480" className="dg-line" />
      <text x="40" y="136" className="dg-label">main</text>
      {[70, 150, 230].map((y, i) => (
        <g key={y} style={{ "--k": i } as React.CSSProperties}>
          <path d={branch(y)} className="dg-draw dg-accent" pathLength={1} />
          <text x="214" y={y - 10} className="dg-label dg-fade">{`agent ${i + 1} · own worktree`}</text>
          <circle r="4" className="dg-dot dg-travel" style={{ offsetPath: `path("${branch(y)}")` }} />
        </g>
      ))}
      <circle cx="118" cy="150" r="5" className="dg-node" />
      <circle cx="422" cy="150" r="5" className="dg-node" />
      <text x="400" y="178" className="dg-label dg-fade dg-late">merged back</text>
    </svg>
  );
}

function Mcp() {
  const servers = [
    { y: 70, name: "files", via: "stdio" },
    { y: 150, name: "github", via: "preset" },
    { y: 230, name: "postgres", via: "preset" },
  ];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="dg" aria-hidden="true">
      <rect x="36" y="118" width="112" height="64" rx="12" className="dg-box" />
      <text x="92" y="155" textAnchor="middle" className="dg-title">rylow</text>
      <rect x="196" y="40" width="40" height="220" rx="8" className="dg-gate" />
      <text x="216" y="276" textAnchor="middle" className="dg-label dg-fade">untrusted</text>
      {servers.map((s, i) => {
        const d = `M372 ${s.y} C 300 ${s.y}, 260 150, 148 150`;
        return (
          <g key={s.name} style={{ "--k": i } as React.CSSProperties}>
            <rect x="372" y={s.y - 22} width="112" height="44" rx="10" className="dg-box dg-fade" />
            <text x="388" y={s.y + 1} className="dg-title dg-fade">{s.name}</text>
            <text x="388" y={s.y + 15} className="dg-label dg-fade">{s.via}</text>
            <path d={d} className="dg-draw" pathLength={1} />
            <circle r="3.5" className="dg-dot dg-travel" style={{ offsetPath: `path("${d}")` }} />
          </g>
        );
      })}
    </svg>
  );
}

function Sessions() {
  const days = ["mon", "tue", "wed", "today"];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="dg" aria-hidden="true">
      <path d="M40 210 H480" className="dg-line" />
      {days.map((d, i) => (
        <g key={d} style={{ "--k": i } as React.CSSProperties} className="dg-fade">
          <rect x={48 + i * 110} y="120" width="92" height="64" rx="10" className={i === 3 ? "dg-box dg-box-on" : "dg-box"} />
          {[0, 1, 2].map((l) => (
            <rect key={l} x={60 + i * 110} y={134 + l * 14} width={[56, 68, 40][l]} height="5" rx="2.5" className="dg-bar" />
          ))}
          <text x={94 + i * 110} y="232" textAnchor="middle" className="dg-label">{d}</text>
        </g>
      ))}
      <path d="M380 118 C 380 60, 150 60, 150 116" className="dg-draw dg-accent dg-late" pathLength={1} />
      <text x="265" y="54" textAnchor="middle" className="dg-title dg-fade dg-late">/resume</text>
      <circle cx="104" cy="148" r="22" className="dg-lens dg-fade dg-late" />
      <path d="M120 164 L134 178" className="dg-lens-handle dg-fade dg-late" />
      <text x="104" y="104" textAnchor="middle" className="dg-label dg-fade dg-late">/recall</text>
    </svg>
  );
}

function Headless() {
  // A CI job: rylow run streams JSON events (real type names), its run.result ends the run, and the
  // exit code is what the pipeline reads.
  const events = [
    { type: "session.started", rest: ", ...}" },
    { type: "tool.completed", rest: ", ...}" },
    { type: "tool.completed", rest: ", ...}" },
  ];
  const nodes = [
    { x: 70, label: "git push" },
    { x: 200, label: "rylow run" },
    { x: 330, label: "run.result" },
    { x: 450, label: "exit 0" },
  ];
  const track = "M70 248 H450";
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="dg" aria-hidden="true">
      <rect x="20" y="10" width="480" height="168" rx="12" className="dg-box" />
      <path d="M20 34 H500" className="dg-line" />
      {[0, 1, 2].map((i) => (
        <circle key={i} cx={36 + i * 13} cy="22" r="4" className="dg-light" />
      ))}
      <text x="260" y="26" textAnchor="middle" className="dg-label">ci · rylow run</text>
      <text x="36" y="60" className="dg-mono dg-cmd dg-type" style={{ "--k": 0 } as React.CSSProperties}>
        <tspan className="dg-dim">$ </tspan>rylow run --json --yes <tspan className="dg-str">"fix the failing test"</tspan>
      </text>
      {events.map((e, i) => (
        <text key={e.type + i} x="36" y={88 + i * 21} className="dg-mono dg-json dg-type" style={{ "--k": i + 1 } as React.CSSProperties}>
          {'{"type":"'}
          <tspan className="dg-key">{e.type}</tspan>
          {'"'}
          {e.rest}
        </text>
      ))}
      <text x="36" y="160" className="dg-mono dg-json dg-type" style={{ "--k": 4 } as React.CSSProperties}>
        {'{"type":"'}
        <tspan className="dg-ok">run.result</tspan>
        {'","data":{"status":"success","exitCode":0}}'}
      </text>

      <path d={track} className="dg-line" />
      <path d={track} className="dg-draw dg-accent dg-pipe" pathLength={1} />
      {nodes.map((n, i) => (
        <g key={n.label} style={{ "--k": i } as React.CSSProperties}>
          <circle cx={n.x} cy="248" r="8" className={`dg-stop ${i === nodes.length - 1 ? "dg-stop-end" : ""}`} />
          <text x={n.x} y="276" textAnchor="middle" className="dg-label">{n.label}</text>
        </g>
      ))}
      <path d="M446 248 l3 3 l6 -7" className="dg-tick" pathLength={1} />
      <circle r="4" className="dg-dot dg-run" style={{ offsetPath: `path("${track}")` }} />
    </svg>
  );
}

function Private() {
  const inside = ["your code", "rylow", "local model"];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="dg" aria-hidden="true">
      <rect x="40" y="40" width="290" height="220" rx="22" className="dg-boundary dg-draw" pathLength={1} />
      <text x="58" y="66" className="dg-label">your machine</text>
      {inside.map((t, i) => (
        <g key={t} style={{ "--k": i } as React.CSSProperties} className="dg-fade">
          <rect x="74" y={88 + i * 54} width="222" height="40" rx="10" className={i === 1 ? "dg-box dg-box-on" : "dg-box"} />
          <text x="185" y={113 + i * 54} textAnchor="middle" className="dg-title">{t}</text>
        </g>
      ))}
      {["account", "telemetry"].map((t, i) => (
        <g key={t} className="dg-fade dg-late" style={{ "--k": i } as React.CSSProperties}>
          <text x="420" y={120 + i * 60} textAnchor="middle" className="dg-title dg-off">{t}</text>
          <path d={`M378 ${115 + i * 60} H462`} className="dg-strike dg-draw" pathLength={1} />
        </g>
      ))}
    </svg>
  );
}

const FEATURES: { id: string; title: string; text: string; href: string; art: ReactNode }[] = [
  { id: "agents", title: "Sub-agents", text: "Hand off part of a task. Each sub-agent works in its own git worktree, then merges back.", href: "/docs/sub-agents/", art: <Agents /> },
  { id: "mcp", title: "MCP servers", text: "Plug in tools over MCP. Everything they return is marked untrusted before the model reads it.", href: "/docs/mcp/", art: <Mcp /> },
  { id: "sessions", title: "Sessions", text: "Every chat is saved. Pick one up with /resume, search back through it with /recall.", href: "/docs/sessions/", art: <Sessions /> },
  { id: "headless", title: "Scripts and CI", text: "rylow run works without the UI and streams JSON events; the exit code tells your pipeline.", href: "/docs/headless/", art: <Headless /> },
  { id: "private", title: "No account, no telemetry", text: "Nothing to sign up for and no usage data. With a local model, nothing leaves your machine.", href: "/docs/security/", art: <Private /> },
];

/**
 * "There when you need more": the deeper features as an explorer. Pick one on the left (hover,
 * focus or click) and its diagram draws itself on the right; while the section is in view and
 * nobody is choosing, it moves to the next feature every few seconds. Reduced motion: no autoplay,
 * diagrams appear without drawing.
 */
export function MoreSection() {
  const [on, setOn] = useState(0);
  const [held, setHeld] = useState(false);
  const reduce = useReducedMotion();
  const root = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.45 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!inView || held || reduce) return;
    const t = window.setTimeout(() => setOn((i) => (i + 1) % FEATURES.length), 5200);
    return () => clearTimeout(t);
  }, [on, inView, held, reduce]);

  const f = FEATURES[on];
  return (
    <section ref={root} data-world="flies" aria-labelledby="more" className="pt-36 max-sm:pt-24" onPointerLeave={() => setHeld(false)}>
      <Reveal as="h2" className="reveal-words text-headline leading-[1.05] font-semibold tracking-[-0.02em] text-ink max-sm:text-[2rem]">
        <span id="more" className="relative -top-24 block" aria-hidden="true" />
        <Words text="There when you need more." />
      </Reveal>

      <div className="more-grid mt-12">
        <ul className="more-list" aria-label="Features">
          {FEATURES.map((x, i) => (
            <li key={x.id}>
              <button
                type="button"
                className="more-item"
                data-on={i === on}
                aria-pressed={i === on}
                onClick={() => {
                  setOn(i);
                  setHeld(true);
                }}
                onPointerEnter={() => {
                  setOn(i);
                  setHeld(true);
                }}
                onFocus={() => {
                  setOn(i);
                  setHeld(true);
                }}
              >
                {i === on && (
                  <motion.span
                    layoutId="more-on"
                    className="more-item-bg"
                    transition={reduce ? { duration: 0 } : { type: "spring", duration: 0.4, bounce: 0.12 }}
                  />
                )}
                <span className="more-item-title">{x.title}</span>
                <span className="more-item-text">
                  <span className="more-item-clip">{x.text}</span>
                </span>
                {/* Autoplay progress: a hairline that fills while this feature is shown. */}
                {i === on && inView && !held && !reduce && <span key={on} className="more-item-progress" />}
              </button>
            </li>
          ))}
        </ul>

        <div className="more-stage" aria-live="polite">
          <div key={f.id} className="more-art" data-reduce={reduce ? "true" : undefined}>
            {f.art}
          </div>
          <Link href={f.href} className="more-link group">
            Read about {f.title.toLowerCase()}
            <IconArrowRight size={14} className="transition-transform duration-200 group-hover:translate-x-0.5" />
          </Link>
        </div>
      </div>
    </section>
  );
}
