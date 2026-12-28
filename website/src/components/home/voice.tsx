"use client";

import { AnimatePresence, motion } from "motion/react";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { SectionHead } from "./section-head";
import { VoiceWave, type WaveHandle } from "./voice-wave";

// The browser's speech recognition (Web Speech API). Chrome, Edge and Safari have it; Firefox
// does not, and gets the scripted demo instead.
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};
const getRecognition = (): (new () => Recognition) | null => {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};

/** Rylow's developer words, the common ones: "src slash api dot ts" becomes "src/api.ts". */
function devWords(text: string) {
  return text
    .replace(/\s+slash\s+/gi, "/")
    .replace(/(\w)\s+dot\s+(\w)/gi, "$1.$2")
    .replace(/\s+dash\s+/gi, "-")
    .replace(/\s+underscore\s+/gi, "_");
}

const HOLD_MS = 320; // a held Space, not a typed one (the CLI waits for the key to be held)
const DEMO = "add a retry to the fetch in src/api.ts";

type Phase = "idle" | "listening" | "finishing";

/**
 * Hold to talk, for real: hold Space in the prompt (or hold the key below) and speak; your words
 * appear grey as you talk, settle when you let go, and Enter sends them into the session above,
 * which clears the prompt, as in the CLI. The wave follows your microphone's level. Without
 * speech recognition in the browser, the same panel plays a short scripted demo instead.
 */
export function VoiceSection() {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [text, setText] = useState("");
  const [interim, setInterim] = useState("");
  const [sent, setSent] = useState<{ id: number; text: string } | null>(null);
  const [info, setInfo] = useState(false);
  // The terminal cursor: where the caret is, while the prompt has focus.
  const [caret, setCaret] = useState<number | null>(null);
  const syncCaret = () => {
    const el = input.current;
    setCaret(el && document.activeElement === el ? (el.selectionStart ?? el.value.length) : null);
  };
  const [error, setError] = useState<string | null>(null);
  const wave = useRef<WaveHandle>(null);
  const input = useRef<HTMLInputElement>(null);
  const rec = useRef<Recognition | null>(null);
  const finals = useRef("");
  const raf = useRef(0);
  const level = useRef(0);
  const presence = useRef(0.57);
  const listening = useRef(false);
  const audio = useRef<{ stream: MediaStream; ctx: AudioContext; an: AnalyserNode } | null>(null);
  const holdTimer = useRef(0);
  const spaceDown = useRef(false);

  useEffect(() => {
    setSupported(getRecognition() !== null);
    // At rest the wave is the CLI's flat line, so the panel never looks empty.
    wave.current?.draw(0, 0, 0.57);
  }, []);

  // One loop draws the wave from the live microphone level (or the demo's), then rests.
  const loop = useCallback((now: number) => {
    const a = audio.current;
    if (a) {
      const buf = new Uint8Array(a.an.fftSize);
      a.an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += ((v - 128) / 128) ** 2;
      const rms = Math.sqrt(sum / buf.length);
      level.current += (Math.min(1, rms * 6) - level.current) * 0.35;
    } else if (!listening.current) {
      level.current *= 0.85;
    }
    // Listening grows the bump; at rest it settles back to the flat line (0.57: line drawn, no bump).
    presence.current = listening.current ? Math.min(1, presence.current + 1 / 25) : Math.max(0.57, presence.current - 1 / 13);
    wave.current?.draw(now / 1000, level.current, presence.current);
    if (listening.current || presence.current > 0.57 || level.current > 0.01) raf.current = requestAnimationFrame(loop);
  }, []);
  const kick = useCallback(() => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(loop);
  }, [loop]);

  const stopAudio = () => {
    const a = audio.current;
    audio.current = null;
    if (!a) return;
    for (const t of a.stream.getTracks()) t.stop();
    a.ctx.close().catch(() => {});
  };

  const start = useCallback(async () => {
    if (listening.current) return;
    setError(null);
    const R = getRecognition();
    listening.current = true;
    setPhase("listening");
    kick();
    if (!R) {
      // Scripted demo for browsers without speech recognition.
      let i = 0;
      const words = DEMO.split(" ");
      const tick = () => {
        if (!listening.current) return;
        level.current = 0.4 + 0.5 * Math.random();
        setInterim(words.slice(0, ++i).join(" "));
        if (i < words.length) holdTimer.current = window.setTimeout(tick, 220);
      };
      tick();
      return;
    }
    finals.current = "";
    const r = new R();
    r.lang = "en-US";
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e) => {
      let fin = "";
      let mid = "";
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) fin += res[0].transcript;
        else mid += res[0].transcript;
      }
      finals.current = fin;
      setInterim(devWords(`${fin} ${mid}`.trim()));
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") setError("Microphone blocked. Allow it from the address bar, then try again.");
      else if (e.error === "no-speech") setError("Didn’t catch that. Hold Space and speak a little closer.");
      else if (e.error !== "aborted") setError("Speech recognition stopped. Try again.");
    };
    r.onend = () => {
      const heard = devWords(finals.current.trim() || "");
      if (heard) setText((t) => (t ? `${t} ${heard}` : heard));
      setInterim("");
      listening.current = false;
      setPhase("idle");
      stopAudio();
      kick();
      input.current?.focus();
    };
    rec.current = r;
    try {
      r.start();
    } catch {
      listening.current = false;
      setPhase("idle");
      return;
    }
    // The wave follows the real microphone level (same permission the recognition asked for).
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!listening.current) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(an);
      audio.current = { stream, ctx, an };
    } catch {}
  }, [kick]);

  const stop = useCallback(() => {
    if (!listening.current) return;
    if (rec.current) {
      setPhase("finishing");
      rec.current.stop();
      rec.current = null;
      return;
    }
    // Demo: the words settle as the final text.
    clearTimeout(holdTimer.current);
    listening.current = false;
    setText(DEMO);
    setInterim("");
    setPhase("idle");
    kick();
  }, [kick]);

  const cancel = useCallback(() => {
    clearTimeout(holdTimer.current);
    rec.current?.abort();
    rec.current = null;
    finals.current = "";
    listening.current = false;
    stopAudio();
    setInterim("");
    setPhase("idle");
    kick();
  }, [kick]);

  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
      clearTimeout(holdTimer.current);
      rec.current?.abort();
      stopAudio();
    },
    [],
  );

  const send = () => {
    const t = text.trim();
    if (!t) return;
    setSent((s) => ({ id: (s?.id ?? 0) + 1, text: t }));
    setText("");
  };

  // In the prompt: a quick Space types a space; a held Space starts listening (and the spaces the
  // key typed while held are taken back), as in the CLI. Enter sends, Esc cancels.
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      send();
    } else if (e.key === "Escape") cancel();
    else if (e.key === " ") {
      if (e.repeat) {
        if (listening.current) e.preventDefault();
        return;
      }
      spaceDown.current = true;
      const before = text;
      holdTimer.current = window.setTimeout(() => {
        if (!spaceDown.current) return;
        setText(before);
        void start();
      }, HOLD_MS);
    }
  };
  const onKeyUp = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== " ") return;
    spaceDown.current = false;
    clearTimeout(holdTimer.current);
    if (listening.current) stop();
  };

  const isListening = phase === "listening";
  return (
    <section data-world="aurora" aria-labelledby="voice" className="py-28 max-sm:py-20">
      <SectionHead id="voice" title="Or just say it.">
        Hold <kbd className="rounded-md border border-line-strong px-1.5 py-0.5 font-mono text-[0.85em] text-ink">Space</kbd>{" "}
        and talk. Your words land in the prompt, and{" "}
        <span className="text-ink">nothing is sent until you press Enter</span>.
      </SectionHead>

      <div className="voice-panel relative mt-12 rounded-2xl p-5 sm:p-7">
        {/* About this demo: a small "i" in the corner; its note opens on hover, focus or click. */}
        <div className="voice-info" onPointerEnter={() => setInfo(true)} onPointerLeave={() => setInfo(false)}>
          <button
            type="button"
            className="voice-info-btn pressable"
            aria-label="About this voice demo"
            aria-expanded={info}
            aria-controls="voice-info-note"
            onClick={() => setInfo((v) => !v)}
            onFocus={() => setInfo(true)}
            onBlur={() => setInfo(false)}
          >
            i
          </button>
          <AnimatePresence>
            {info && (
              <motion.p
                id="voice-info-note"
                role="note"
                className="voice-info-note"
                initial={{ opacity: 0, y: -4, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: 0.18, ease: [0.22, 1, 0.36, 1] } }}
                exit={{ opacity: 0, y: -4, scale: 0.97, transition: { duration: 0.12 } }}
              >
                {supported === false
                  ? "Your browser has no speech recognition, so this plays a short demo. Try Chrome, Edge or Safari."
                  : "Uses your browser’s speech recognition; in Chrome the audio goes to Google to be transcribed. Rylow’s own voice input runs on your machine."}
              </motion.p>
            )}
          </AnimatePresence>
        </div>
        <div className="font-mono text-[15px] max-sm:text-[13px]">
          {/* The last prompt sent, as the CLI echoes it; a new one lifts the old one out. */}
          <div className="voice-history" aria-live="polite">
            <AnimatePresence mode="popLayout" initial={false}>
              {sent && (
                <motion.p
                  key={sent.id}
                  className="voice-sent"
                  initial={{ opacity: 0, y: 14, filter: "blur(4px)" }}
                  animate={{ opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: 0.4, ease: [0.22, 1, 0.36, 1] } }}
                  exit={{ opacity: 0, y: -12, filter: "blur(4px)", transition: { duration: 0.22, ease: [0.4, 0, 1, 1] } }}
                >
                  <span className="text-ink-3">&gt;</span> {sent.text}
                </motion.p>
              )}
            </AnimatePresence>
          </div>

          <div className="flex h-7 items-center gap-4 text-[13px]" aria-live="polite">
            <span className={`flex items-center gap-2 ${phase === "idle" ? "hidden" : ""}`}>
              <span className="size-2 rounded-full bg-rose" />
              <span className={phase === "finishing" ? "voice-shimmer text-ink-2" : "text-ink"}>
                {phase === "finishing" ? "Transcribing…" : "Listening"}
              </span>
            </span>
            {phase === "idle" && <span className="text-ink-3">hold Space to talk</span>}
            <span className={`text-ink-3 transition-opacity duration-200 max-sm:hidden ${isListening ? "opacity-100" : "opacity-0"}`}>
              release to stop
            </span>
            <span className={`text-ink-3 transition-opacity duration-200 max-sm:hidden ${isListening ? "opacity-100" : "opacity-0"}`}>
              Esc cancels
            </span>
          </div>
          <VoiceWave ref={wave} className="h-10 w-full text-ink" />

          <label className="voice-composer mt-2 flex min-h-12 items-center gap-3 rounded-xl px-4 py-3">
            <span className="text-violet" aria-hidden="true">
              &gt;
            </span>
            <span className="relative min-w-0 flex-1">
              <input
                ref={input}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setCaret(e.target.selectionStart);
                }}
                onSelect={syncCaret}
                onFocus={syncCaret}
                onBlur={() => setCaret(null)}
                onKeyDown={onKeyDown}
                onKeyUp={onKeyUp}
                placeholder={phase === "idle" && !text ? "Hold Space and speak, or type" : ""}
                aria-label="Prompt. Hold Space to talk, Enter to send."
                className="voice-input w-full bg-transparent text-ink outline-none placeholder:text-ink-3"
                spellCheck={false}
                autoComplete="off"
              />
              {caret !== null && !interim && (
                <span className="voice-interim" aria-hidden="true">
                  <span className="invisible">{text.slice(0, caret)}</span>
                  <span className="voice-block">{text[caret] ?? " "}</span>
                </span>
              )}
              {interim && (
                <span className="voice-interim" aria-hidden="true">
                  <span className="invisible">{text ? `${text} ` : ""}</span>
                  <span className="text-ink-3">{interim}</span>
                </span>
              )}
            </span>
          </label>
          <div className="mt-2 flex min-h-5 items-center justify-between gap-4 text-[12.5px] text-ink-3">
            <span>{error ?? (text ? "Enter to send" : " ")}</span>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-4">
          <button
            type="button"
            className="voice-key select-none"
            data-pressed={isListening}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              void start();
            }}
            onPointerUp={stop}
            onPointerCancel={stop}
            onKeyDown={(e) => {
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                if (!e.repeat) void start();
              } else if (e.key === "Escape") cancel();
            }}
            onKeyUp={(e) => {
              if (e.key === " " || e.key === "Enter") stop();
            }}
            aria-label="Hold Space to talk"
          >
            Space
          </button>

        </div>
      </div>
    </section>
  );
}
