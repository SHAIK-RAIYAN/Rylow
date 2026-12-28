"use client";

import { type KeyboardEvent, useRef, useState } from "react";
import { TextSwap } from "@/components/motion/text-swap";
import { type Frame, Screen } from "@/components/terminal/screen";
import themeFrames from "@/data/frames/themes.json";
import { SHOWN_THEMES, type ShownThemeId } from "@/data/themes";
import { SectionHead } from "./section-head";

const frames = themeFrames as unknown as Record<ShownThemeId, Frame>;

/**
 * Twelve of Rylow's 21 themes, each a real frame captured from the CLI in that theme. Picking a
 * swatch re-themes the window (ground, title bar and text) with one cross-fade; arrow keys move
 * through the swatches (radio group with a roving tab stop).
 */
export function ThemesSection() {
  const [id, setId] = useState<ShownThemeId>("catppuccin-mocha");
  const group = useRef<HTMLDivElement>(null);
  const theme = SHOWN_THEMES.find((t) => t.id === id) ?? SHOWN_THEMES[0];
  const light = ["github-light", "catppuccin-latte", "solarized-light", "rose-pine-dawn"].includes(id);

  const onKey = (e: KeyboardEvent) => {
    const i = SHOWN_THEMES.findIndex((t) => t.id === id);
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = SHOWN_THEMES[(i + step + SHOWN_THEMES.length) % SHOWN_THEMES.length];
    setId(next.id);
    group.current?.querySelector<HTMLButtonElement>(`[data-id="${next.id}"]`)?.focus();
  };

  return (
    <section aria-labelledby="themes" className="py-28 max-sm:py-20">
      <SectionHead id="themes" title="Make it feel like yours.">
        <span className="text-ink">21 themes</span>, dark and light, from palettes you already know. Switch any time
        with <code className="font-mono text-[0.92em] text-ink">/theme</code>.
      </SectionHead>

      <div className="mt-12 flex flex-wrap items-center gap-x-6 gap-y-4">
        <div ref={group} className="flex flex-wrap gap-2" role="radiogroup" aria-label="Theme" onKeyDown={onKey}>
          {SHOWN_THEMES.map((t) => {
            const active = t.id === id;
            return (
              // biome-ignore lint/a11y/useSemanticElements: styled radio swatch with role and aria-checked
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={t.name}
                title={t.name}
                data-id={t.id}
                tabIndex={active ? 0 : -1}
                onClick={() => setId(t.id)}
                className="swatch pressable relative size-9 rounded-full"
                data-active={active}
                style={{ background: `linear-gradient(135deg, ${t.bg} 0 52%, ${t.accent} 52% 100%)` }}
              />
            );
          })}
        </div>
        <p className="text-[14px] text-ink-2">
          <TextSwap swapKey={id}>{theme.name}</TextSwap>
        </p>
      </div>

      <div
        className="theme-window mt-6 overflow-hidden rounded-xl"
        style={{ background: theme.bg, ["--tw-bar" as string]: light ? "rgb(0 0 0 / 0.05)" : "rgb(255 255 255 / 0.04)" }}
      >
        <div className="relative flex h-[30px] items-center px-[13px]" style={{ background: "var(--tw-bar)" }}>
          <span className="flex gap-2" aria-hidden="true">
            <span className="mac-light bg-[#ff5f57]" />
            <span className="mac-light bg-[#febc2e]" />
            <span className="mac-light bg-[#28c840]" />
          </span>
          <span className="mac-title" style={{ color: theme.fg, opacity: 0.6 }}>
            {theme.name}
          </span>
        </div>
        <div className="term-fit">
          <Screen key={id} frame={frames[id]} theme="dark" ground={{ bg: theme.bg, fg: theme.fg }} className="theme-swap" />
        </div>
      </div>
    </section>
  );
}
