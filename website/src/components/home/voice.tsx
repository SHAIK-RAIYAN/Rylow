"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SectionHead } from "./section-head";
import { VoiceWave, type WaveHandle } from "./voice-wave";

// What the demo "hears", word by word, and what Rylow's developer vocabulary makes of it.
const SPOKEN = ["add", "a", "retry", "to", "the", "fetch", "in", "src", "slash", "api", "dot", "ts"];
const FINAL_BEFORE = "add a retry to the fetch in ";
const FINAL_PATH = "src/api.ts";

type Phase = "idle" | "listening" | "transcribing" | "done";

/**
 * Hold to talk, as in the CLI: press and hold the key (mouse, touch, or Space while it is
 * focused). The wave appears (line outward, then the bump rises), words arrive grey; release
 * flattens the bump and shows "Transcribing…", then the final words sit in the prompt. Nothing
 * is ever sent. A demo: no microphone is used.
 */
export function VoiceSection() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [heard, setHeard] = useState(0);
  const wave = useRef<WaveHandle>(null);
  const raf = useRef(0);
  const timer = useRef(0);
  const s = useRef({ phase: "idle" as Phase, presence: 0, level: 0, heard: 0, lastWord: 0 });
  const reduce = useRef(false);

  useEffect(() => {
    reduce.current = matchMedia("(prefers-reduced-motion: reduce)").matches;
    return () => {
      cancelAnimationFrame(raf.current);
      clearTimeout(timer.current);
    };
  }, []);

  const loop = useCallback((now: number) => {
    const st = s.current;
    const t = now / 1000;
    if (st.phase === "listening") {
      st.presence = Math.min(1, st.presence + 1 / (0.42 * 60));
      // A speaking voice: syllable bursts with softer gaps between words.
      st.level = 0.3 + 0.5 * Math.max(0, Math.sin(t * 9.3)) * (0.6 + 0.4 * Math.sin(t * 2.1));
      if (st.heard < SPOKEN.length && now - st.lastWord > 210) {
        st.heard += 1;
        st.lastWord = now;
        setHeard(st.heard);
      }
    } else if (st.phase === "transcribing") {
      st.level += (0 - st.level) * 0.18;
    } else {
      st.presence = Math.max(0, st.presence - 1 / (0.22 * 60));
      st.level *= 0.85;
    }
    wave.current?.draw(t, st.level, reduce.current ? (st.presence > 0 ? 1 : 0) : st.presence);
    if (st.phase === "listening" || st.phase === "transcribing" || st.presence > 0) {
      raf.current = requestAnimationFrame(loop);
    }
  }, []);

  const kick = useCallback(() => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(loop);
  }, [loop]);

  const start = useCallback(() => {
    const st = s.current;
    if (st.phase === "listening" || st.phase === "transcribing") return;
    clearTimeout(timer.current);
    // The CLI waits for the key to be held; the first word lands just after the line draws.
    Object.assign(st, { phase: "listening", heard: 0, lastWord: performance.now() + 240 });
    setHeard(0);
    setPhase("listening");
    kick();
  }, [kick]);

  const stop = useCallback(() => {
    const st = s.current;
    if (st.phase !== "listening") return;
    st.phase = "transcribing";
    setPhase("transcribing");
    timer.current = window.setTimeout(() => {
      st.phase = "done";
      setHeard(SPOKEN.length);
      setPhase("done");
      kick();
    }, 900);
  }, [kick]);

  const reset = useCallback(() => {
    const st = s.current;
    clearTimeout(timer.current);
    st.phase = "idle";
    setPhase("idle");
    setHeard(0);
    kick();
  }, [kick]);

  // Play it once on its own when the panel comes into view (hold ~2.7 s, release), so the
  // section never sits empty; the result stays in the prompt until someone tries it themselves.
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    let t1 = 0;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        io.disconnect();
        if (s.current.phase !== "idle") return;
        start();
        t1 = window.setTimeout(stop, reduce.current ? 200 : 2700);
      },
      { threshold: 0.6 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      clearTimeout(t1);
    };
  }, [start, stop]);

  const listening = phase === "listening";
  const row = phase === "listening" || phase === "transcribing";

  return (
    <section aria-labelledby="voice" className="py-28 max-sm:py-20">
      <SectionHead id="voice" title="Or just say it.">
        Hold <kbd className="rounded-md border border-line-strong px-1.5 py-0.5 font-mono text-[0.85em] text-ink">Space</kbd>{" "}
        and talk. Your words land in the prompt, and{" "}
        <span className="text-ink">nothing is sent until you press Enter</span>.
      </SectionHead>

      <div ref={panel} className="voice-panel mt-12 rounded-2xl p-5 sm:p-7">
        <div className="font-mono text-[15px] max-sm:text-[13px]">
          {/* The voice row, where the CLI draws it: status words, then the wave. */}
          <div className="flex h-7 items-center gap-4 text-[13px]" aria-live="polite">
            <span className={`flex items-center gap-2 transition-opacity duration-200 ${row ? "opacity-100" : "opacity-0"}`}>
              <span className="size-2 rounded-full bg-rose" />
              <span className={phase === "transcribing" ? "voice-shimmer text-ink-2" : "text-ink"}>
                {phase === "transcribing" ? "Transcribing…" : "Listening"}
              </span>
            </span>
            <span className={`text-ink-3 transition-opacity duration-200 max-sm:hidden ${listening ? "opacity-100" : "opacity-0"}`}>
              release to stop
            </span>
            <span className={`text-ink-3 transition-opacity duration-200 max-sm:hidden ${listening ? "opacity-100" : "opacity-0"}`}>
              Esc cancels
            </span>
          </div>
          <VoiceWave ref={wave} className="h-10 w-full text-ink" />

          <div className="voice-composer mt-2 flex min-h-12 items-center gap-3 rounded-xl px-4 py-3">
            <span className="text-violet">&gt;</span>
            <span className="min-w-0 flex-1 leading-relaxed">
              {phase === "idle" && <span className="text-ink-3">Ask anything, or / for commands</span>}
              {row && <span className="text-ink-3">{SPOKEN.slice(0, heard).join(" ")}</span>}
              {phase === "done" && (
                <span className="voice-final text-ink">
                  {FINAL_BEFORE}
                  <span className="text-sky">{FINAL_PATH}</span>
                  <span className="voice-caret" aria-hidden="true" />
                </span>
              )}
            </span>
          </div>
          <div className="mt-2 flex h-5 items-center justify-between gap-4 text-[12.5px] text-ink-3">
            <span className={`transition-opacity duration-300 ${phase === "done" ? "opacity-100" : "opacity-0"}`}>
              Enter to send
            </span>
            <span className={`truncate transition-opacity duration-300 ${phase === "done" ? "opacity-100" : "opacity-0"}`}>
              “src slash api dot ts” became <span className="text-sky">src/api.ts</span>
            </span>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-4">
          <button
            type="button"
            className="voice-key select-none"
            data-pressed={listening}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              start();
            }}
            onPointerUp={stop}
            onPointerCancel={stop}
            onKeyDown={(e) => {
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                if (!e.repeat) start();
              } else if (e.key === "Escape") reset();
            }}
            onKeyUp={(e) => {
              if (e.key === " " || e.key === "Enter") stop();
            }}
            aria-label="Hold Space to talk (demo)"
          >
            Space
          </button>
          <span className="text-[13.5px] text-ink-3">
            {phase === "done" ? (
              <button
                type="button"
                onClick={reset}
                className="text-ink-2 underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink"
              >
                Try again
              </button>
            ) : (
              "Press and hold. Demo only, no microphone."
            )}
          </span>
        </div>
      </div>
    </section>
  );
}
