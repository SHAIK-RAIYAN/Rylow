"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { IconCheck, IconCopy } from "@/components/icons";

/**
 * transitions.dev 53 "copy to clipboard": the copy icon cross-blurs into a check (drawn with a
 * stroke), the tooltip opens with the click, eases its width and swaps Copy → Copied, then
 * everything reverts after --copy-revert. The live region announces the copy.
 */
export function CopyButton({ text, label = "Copy command" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied">("idle");
  const [tipOpen, setTipOpen] = useState(false);
  const [tipText, setTipText] = useState("Copy");
  const [swapping, setSwapping] = useState(false);
  const [tipW, setTipW] = useState<number>();
  const spanRef = useRef<HTMLSpanElement>(null);
  const hover = useRef(false);
  const timers = useRef<number[]>([]);

  const measure = useCallback((t: string) => {
    const el = spanRef.current;
    if (!el) return undefined;
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return undefined;
    const cs = getComputedStyle(el);
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    return Math.ceil(ctx.measureText(t).width) + 24;
  }, []);

  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  };
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  useEffect(() => setTipW(measure("Copy")), [measure]);

  const swapLabel = (t: string) => {
    setTipW(measure(t));
    setSwapping(true);
    later(() => {
      setTipText(t);
      setSwapping(false);
    }, 180);
  };

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard blocked (insecure context): select-free fallback.
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setState("copied");
    setTipOpen(true);
    swapLabel("Copied");
    later(() => {
      setState("idle");
      swapLabel("Copy");
      if (!hover.current) setTipOpen(false);
    }, 1500);
  };

  return (
    <div className="t-copy" data-state={state}>
      <button
        type="button"
        className="t-copy-btn"
        aria-label={label}
        onClick={onCopy}
        onPointerEnter={() => {
          hover.current = true;
          later(() => hover.current && setTipOpen(true), 80);
        }}
        onPointerLeave={() => {
          hover.current = false;
          if (state !== "copied") setTipOpen(false);
        }}
        onFocus={() => setTipOpen(true)}
        onBlur={() => state !== "copied" && setTipOpen(false)}
        data-drawn={state === "copied"}
      >
        <IconCopy className="t-copy-icon" />
        <IconCheck className="t-copy-check" />
      </button>
      <div
        className="t-copy-tip"
        data-state={tipOpen ? "open" : "closed"}
        style={tipW ? ({ "--tip-w": `${tipW}px` } as React.CSSProperties) : undefined}
        aria-hidden="true"
      >
        <span ref={spanRef} className={swapping ? "is-swap" : undefined}>
          {tipText}
        </span>
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {state === "copied" ? "Copied to clipboard" : ""}
      </span>
    </div>
  );
}
