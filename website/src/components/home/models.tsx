"use client";

import { motion, useReducedMotion } from "motion/react";
import { useState } from "react";
import { MacWindow } from "@/components/terminal/mac-window";
import { type Frame, Screen } from "@/components/terminal/screen";
import { TextSwap } from "@/components/motion/text-swap";
import modelsData from "@/data/frames/models.json";
import { LogoStrip } from "./logo-strip";
import { SectionHead } from "./section-head";

const frames = modelsData as unknown as Record<"free" | "local" | "key", Frame>;

const OPTIONS = [
  {
    id: "free",
    title: "Start free",
    text: "Free cloud models are listed first, so you can try Rylow without paying.",
    note: "free, and it says so",
    model: "qwen/qwen3-coder:free",
  },
  {
    id: "local",
    title: "Run it on your machine",
    text: "Rylow finds Ollama, LM Studio, llama.cpp, vLLM and Jan on its own. No key needed.",
    note: "local model, no key",
    model: "qwen3-coder:30b",
  },
  {
    id: "key",
    title: "Use your own key",
    text: "OpenAI, Anthropic, Google and 11 more providers, or any OpenAI-compatible endpoint.",
    note: "your key, your account",
    model: "claude-sonnet-4-5",
  },
] as const;

type Id = (typeof OPTIONS)[number]["id"];

/** Column of the model name in the status line (last row), for the annotation's leader. */
function modelColumn(frame: Frame, model: string) {
  const text = frame.lines[frame.lines.length - 1].map((r) => r.t).join("");
  const at = text.indexOf(model);
  return at < 0 ? frame.cols - 20 : at + model.length / 2;
}

export function ModelsSection() {
  const [id, setId] = useState<Id>("free");
  const reduce = useReducedMotion();
  const opt = OPTIONS.find((o) => o.id === id) ?? OPTIONS[0];
  const frame = frames[id];
  const col = modelColumn(frame, opt.model);

  return (
    <section aria-labelledby="models" className="py-28 max-sm:py-20">
      <SectionHead id="models" title="Bring any model.">
        Free, local or <span className="text-ink">your own key</span>. Switch with{" "}
        <code className="font-mono text-[0.92em] text-ink">/model</code> whenever you like, even mid-chat.
      </SectionHead>

      <div className="mt-12 grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Where the model runs">
        {OPTIONS.map((o) => {
          const active = o.id === id;
          return (
            // biome-ignore lint/a11y/useSemanticElements: a styled radio card; role and aria-checked are set
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setId(o.id)}
              className="group relative flex flex-col items-start justify-start rounded-xl px-4 pt-4 pb-5 text-left transition-colors duration-200 hover:bg-bg-hover/60"
            >
              <span className={`block text-[15px] font-medium transition-colors duration-200 ${active ? "text-ink" : "text-ink-2"}`}>
                {o.title}
              </span>
              <span className={`mt-1.5 block text-[14px] leading-relaxed transition-colors duration-200 ${active ? "text-ink-2" : "text-ink-3"}`}>
                {o.text}
              </span>
              {active && (
                <motion.span
                  layoutId="model-indicator"
                  className="absolute inset-x-4 bottom-0 h-[2px] rounded-full bg-violet"
                  transition={reduce ? { duration: 0 } : { type: "spring", duration: 0.4, bounce: 0 }}
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="relative mt-6">
        {/* These captures exist in Rylow's dark theme only, so the window stays dark in both site themes. */}
        <MacWindow title="api — rylow" className="mac-window-dark">
          <div className="term-fit">
            <Screen frame={frame} theme="dark" fromRow={11} />
          </div>
        </MacWindow>
        {/* Annotation: a leader from the note down to the model in the status line. */}
        <div
          className="pointer-events-none absolute top-[calc(100%+6px)] flex -translate-x-1/2 flex-col items-center max-sm:hidden"
          style={{ left: `calc(12px + (100% - 24px) * ${col / frame.cols})`, transition: "left 400ms var(--ease-out)" }}
          aria-hidden="true"
        >
          <span className="size-[5px] rounded-full bg-ink-3" />
          <span className="-mt-px h-7 w-px bg-ink-3/60" />
          <span className="mt-1 whitespace-nowrap font-mono text-[12px] text-ink-3">
            <TextSwap swapKey={id}>{opt.note}</TextSwap>
          </span>
        </div>
      </div>

      <div className="mt-24 max-sm:mt-14">
        <LogoStrip />
      </div>
    </section>
  );
}
