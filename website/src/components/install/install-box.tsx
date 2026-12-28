"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SubtleNumber } from "@/components/motion/subtle-number";
import { TextSwap } from "@/components/motion/text-swap";
import { type InstallId, installCommands, site } from "@/lib/site";
import { useWeeklyDownloads } from "@/lib/use-downloads";
import { CopyButton } from "./copy-button";
import { Tabs } from "./tabs";
import "./install.css";

const STORE = "rylow:install";
const BUILT = "rylow:install-built";

type Part = { name: string; x: number; y: number; w: number; h: number; delay: number };

/** Colours the command like a shell prompt: tool, verb, flags, package. */
function Command({ command }: { command: string }) {
  return (
    <>
      {command.split(" ").map((tok, i) => {
        const cls =
          i === 0
            ? "text-ink"
            : tok.startsWith("@")
              ? "text-violet"
              : tok.startsWith("-")
                ? "text-ink-3"
                : "text-ink-2";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: tokens are positional
          <span key={i} className={cls}>
            {i > 0 ? " " : ""}
            {tok}
          </span>
        );
      })}
    </>
  );
}

/**
 * The install command, the best-looking box on the page (owner brief K3/K4). Package-manager
 * tabs slide (transitions.dev 16), the command swaps with a blur (04), the copy button turns
 * into a check (53). On first view of a visit the box is "built live": dashed outlines with
 * their measured px sizes draw in, then the parts fill in and the scaffolding fades.
 */
export function InstallBox({ compact = false, build = true }: { compact?: boolean; build?: boolean }) {
  const [id, setId] = useState<InstallId>("npm");
  const cmd = installCommands.find((c) => c.id === id) ?? installCommands[0];
  const box = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<"idle" | "draft" | "fill" | "done">(build ? "idle" : "done");
  const [parts, setParts] = useState<Part[]>([]);
  const { count, live } = useWeeklyDownloads();

  // Remember the visitor's package manager.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORE) as InstallId | null;
      if (saved && installCommands.some((c) => c.id === saved)) setId(saved);
    } catch {}
  }, []);
  const choose = (next: InstallId) => {
    setId(next);
    try {
      localStorage.setItem(STORE, next);
    } catch {}
  };

  const run = useCallback(() => {
    const root = box.current;
    if (!root) return;
    const r = root.getBoundingClientRect();
    const order = ["box", "tabs", "hint", "command", "copy"];
    const found: Part[] = [];
    for (const el of [root, ...root.querySelectorAll<HTMLElement>("[data-part]")]) {
      const name = el === root ? "box" : (el.dataset.part ?? "");
      const b = el.getBoundingClientRect();
      found.push({
        name,
        x: b.left - r.left,
        y: b.top - r.top,
        w: b.width,
        h: b.height,
        delay: Math.max(0, order.indexOf(name)) * 110,
      });
    }
    setParts(found);
    setPhase("draft");
    const t1 = window.setTimeout(() => setPhase("fill"), 1000);
    const t2 = window.setTimeout(() => setPhase("done"), 1900);
    try {
      sessionStorage.setItem(BUILT, "1");
    } catch {}
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, []);

  // Build once per visit, when the box first scrolls into view. Reduced motion: never.
  useEffect(() => {
    if (!build) return;
    let seen = false;
    try {
      seen = sessionStorage.getItem(BUILT) === "1";
    } catch {}
    if (seen || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPhase("done");
      return;
    }
    const el = box.current;
    if (!el) return;
    let cancel: (() => void) | undefined;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        io.disconnect();
        // Let fonts settle so the measured sizes are the real ones.
        document.fonts.ready.then(() => {
          cancel = run();
        });
      },
      { threshold: 0.6 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      cancel?.();
    };
  }, [build, run]);

  return (
    <div className={compact ? "w-full max-w-[34rem]" : "w-full max-w-[36rem]"}>
      <div ref={box} className="install-box group/box relative" data-phase={phase}>
        <div className="install-row flex items-center justify-between gap-3 px-3 pt-3">
          <div data-part="tabs" className="install-part" style={{ "--i": 0 } as React.CSSProperties}>
            <Tabs
              items={installCommands.map((c) => ({ id: c.id, label: c.label }))}
              value={id}
              onChange={choose}
              label="Package manager"
              idPrefix={compact ? "pm-c" : "pm"}
            />
          </div>
          <span
            data-part="hint"
            className="install-part hidden text-[12px] text-ink-3 sm:block"
            style={{ "--i": 1 } as React.CSSProperties}
          >
            Node {site.node}+
          </span>
        </div>
        <div className="flex items-center gap-3 py-3 pl-4 pr-3">
          <span className="install-part select-none font-mono text-[15px] text-ink-3" aria-hidden="true" style={{ "--i": 2 } as React.CSSProperties}>
            $
          </span>
          <code
            data-part="command"
            className="install-part min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[15px] [scrollbar-width:none]"
            style={{ "--i": 2 } as React.CSSProperties}
            role="tabpanel"
            aria-labelledby={`${compact ? "pm-c" : "pm"}-${id}`}
          >
            <TextSwap swapKey={id}>
              <Command command={cmd.command} />
            </TextSwap>
          </code>
          <div data-part="copy" className="install-part" style={{ "--i": 3 } as React.CSSProperties}>
            <CopyButton text={cmd.command} label={`Copy ${cmd.label} install command`} />
          </div>
        </div>

        {/* Build scaffolding: dashed outlines with their measured sizes. */}
        {phase !== "done" && phase !== "idle" && (
          <div className="install-scaffold pointer-events-none absolute inset-0" aria-hidden="true">
            {parts.map((p) => (
              <div
                key={p.name}
                className={`scaffold-part ${p.name === "box" ? "is-box" : ""}`}
                data-label={p.name === "command" ? "tl" : p.name === "copy" ? "br" : "tr"}
                style={
                  {
                    left: p.x,
                    top: p.y,
                    width: p.w,
                    height: p.h,
                    "--d": `${p.delay}ms`,
                  } as React.CSSProperties
                }
              >
                <span className="scaffold-label">
                  {Math.round(p.w)} × {Math.round(p.h)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {!compact && (
        <div className="install-meta mt-3 flex items-center justify-between px-1 text-[13px] text-ink-3" data-phase={phase}>
          {/* Real npm numbers only (build time, then live); with neither, the line stays empty. */}
          {count !== null ? (
            <p className="flex items-center gap-2" title={live ? "Live from the npm registry" : "From the npm registry at build time"}>
              <span className={`inline-flex size-1.5 rounded-full bg-teal ${live ? "" : "opacity-50"}`} aria-hidden="true" />
              <span>
                <SubtleNumber value={count} className="text-ink-2" /> downloads last week
              </span>
            </p>
          ) : (
            <span />
          )}
          {build && (
            <button
              type="button"
              onClick={() => run()}
              className="group pressable rounded-md px-1.5 py-0.5 text-ink-3 transition-colors duration-150 hover:text-ink-2"
              title="Watch the box get built again"
            >
              Rebuild
            </button>
          )}
        </div>
      )}
    </div>
  );
}
