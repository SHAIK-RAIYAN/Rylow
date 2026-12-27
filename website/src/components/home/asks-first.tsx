"use client";

import { useEffect, useRef, useState } from "react";
import { TextSwap } from "@/components/motion/text-swap";
import { MacWindow } from "@/components/terminal/mac-window";
import { type Frame, Screen } from "@/components/terminal/screen";
import heroDark from "@/data/frames/hero-dark.json";
import heroLight from "@/data/frames/hero-light.json";
import undoDark from "@/data/frames/undo-dark.json";
import undoLight from "@/data/frames/undo-light.json";
import { SectionHead } from "./section-head";

type FrameSet = Record<string, Frame>;
const hd = heroDark as unknown as FrameSet;
const hl = heroLight as unknown as FrameSet;
const ud = undoDark as unknown as FrameSet;
const ul = undoLight as unknown as FrameSet;

// Four beats of one change, all real frames. `row`/`find` place the annotation: the note sits
// over the empty right side of the screen, its leader ending just short of the text it names.
const BEATS = [
  {
    label: "Shows the change",
    line: "It shows you the change first.",
    dark: hd["approval-edit"],
    light: hl["approval-edit"],
    from: 12,
    find: "return token.exp <= now;",
    note: "the exact edit",
  },
  {
    label: "You say yes",
    line: "Say yes, and it's done.",
    dark: ud.edited,
    light: ul.edited,
    from: 12,
    find: "Done. The boundary check",
    note: "saved as a checkpoint",
  },
  {
    label: "/undo",
    line: "Changed your mind? Type /undo.",
    dark: ud["undo-confirm"],
    light: ul["undo-confirm"],
    from: 12,
    find: "Yes, restore them",
    note: "one command",
  },
  {
    label: "Back as it was",
    line: "And the file is back as it was.",
    dark: ud.undone,
    light: ul.undone,
    from: 12,
    find: "Restored 1 file. src/auth.ts",
    note: "nothing lost",
  },
];

/** Row (in the visible crop) and column just past the end of `find`, for the leader. */
function anchor(frame: Frame, from: number, find: string) {
  for (let y = from; y < frame.lines.length; y++) {
    const text = frame.lines[y].map((r) => r.t).join("");
    const at = text.indexOf(find);
    if (at >= 0) return { row: y - from, col: at + find.length };
  }
  return { row: 0, col: 0 };
}

const ROWS = 18;

/**
 * The page's big moment: one change from approval to /undo, pinned while the reader scrolls
 * through four beats (GSAP ScrollTrigger, ~3 screens). Steps are buttons too, so it works by
 * click and keyboard; under reduced motion or on phones nothing pins and the steps switch it.
 */
export function AsksFirst() {
  const [step, setStep] = useState(0);
  const section = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<{ start: number; end: number } | null>(null);

  useEffect(() => {
    const desktop = matchMedia("(min-width: 768px) and (prefers-reduced-motion: no-preference)");
    if (!desktop.matches) return;
    let ctx: { revert: () => void } | undefined;
    let cancelled = false;
    (async () => {
      const [{ gsap }, { ScrollTrigger }] = await Promise.all([import("gsap"), import("gsap/ScrollTrigger")]);
      if (cancelled) return;
      gsap.registerPlugin(ScrollTrigger);
      ctx = gsap.context(() => {
        const st = ScrollTrigger.create({
          trigger: stage.current,
          start: "top top+=56",
          end: `+=${window.innerHeight * 2.4}`,
          pin: stage.current,
          pinSpacing: true,
          onUpdate: (self) => setStep(Math.min(BEATS.length - 1, Math.floor(self.progress * BEATS.length * 0.999))),
        });
        triggerRef.current = st;
      });
    })();
    return () => {
      cancelled = true;
      ctx?.revert();
    };
  }, []);

  // Clicking a step while pinned scrolls to that beat; otherwise it just switches.
  const go = (i: number) => {
    const t = triggerRef.current;
    if (t) {
      const y = t.start + ((t.end - t.start) * (i + 0.5)) / BEATS.length;
      window.scrollTo({ top: y, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
    setStep(i);
  };

  const beat = BEATS[step];
  const a = anchor(beat.dark, beat.from, beat.find);

  return (
    <section aria-labelledby="asks-first" className="pt-28 pb-16 max-sm:pt-20" ref={section}>
      <SectionHead id="asks-first" title="It asks before it acts.">
        Edits and commands wait for your yes. Every change is saved, so{" "}
        <code className="font-mono text-[0.92em] text-ink">/undo</code> can put it back.
      </SectionHead>
      <div ref={stage} className="bg-bg pt-4">

        <div className="mt-6 flex flex-wrap items-center gap-x-1 gap-y-2" role="tablist" aria-label="One change, step by step">
          {BEATS.map((b, i) => (
            <button
              key={b.label}
              type="button"
              role="tab"
              aria-selected={i === step}
              onClick={() => go(i)}
              className={`group relative rounded-lg px-3 py-1.5 text-[13.5px] transition-colors duration-200 ${i === step ? "text-ink" : "text-ink-3 hover:text-ink-2"}`}
            >
              <span className="mr-2 font-mono text-[11px] tabular text-ink-3">{i + 1}</span>
              {b.label}
              <span
                className="absolute inset-x-3 -bottom-0.5 h-px origin-left bg-violet transition-transform duration-300 ease-out"
                style={{ transform: `scaleX(${i === step ? 1 : 0})` }}
              />
            </button>
          ))}
        </div>

        <p className="mt-6 text-title font-medium tracking-[-0.02em] text-ink max-sm:text-lead" aria-live="polite">
          <TextSwap swapKey={String(step)}>{beat.line}</TextSwap>
        </p>

        <div className="relative mt-6">
          <MacWindow title="api — rylow">
            <div className="term-fit relative">
              <Screen frame={beat.dark} theme="dark" className="only-dark" fromRow={beat.from} rows={ROWS} />
              <Screen frame={beat.light} theme="light" className="only-light" fromRow={beat.from} rows={ROWS} />
              {/* Annotation: note over the empty right side, leader ending short of the text. */}
              <div
                className="pointer-events-none absolute flex items-center gap-0 max-sm:hidden"
                style={{
                  top: `calc(10px + var(--term-line) * ${a.row} + var(--term-line) / 2)`,
                  left: `calc(12px + (100% - 24px) * ${(a.col + 2) / beat.dark.cols})`,
                  right: 12,
                  transform: "translateY(-50%)",
                  transition: "top 300ms var(--ease-out), left 300ms var(--ease-out)",
                  ["--term-cols" as string]: beat.dark.cols,
                }}
                aria-hidden="true"
              >
                <span className="size-[5px] shrink-0 rounded-full bg-violet" />
                <span className="h-px flex-1 bg-violet/60" />
                <span className="ml-2 shrink-0 whitespace-nowrap rounded-md bg-violet-soft px-2 py-0.5 font-mono text-[12px] text-violet">
                  <TextSwap swapKey={String(step)}>{beat.note}</TextSwap>
                </span>
              </div>
            </div>
          </MacWindow>
        </div>
      </div>
    </section>
  );
}
