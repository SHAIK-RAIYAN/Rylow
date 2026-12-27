import {
  fadeStyle,
  type Line,
  type RenderCtx,
  renderVoiceWave,
  stringWidth,
  truncateLine,
  waveDone,
  waveLabel,
  waveLine,
} from "@rylow/tui";
import type { VoiceUiState } from "./controller.js";

const BARS_UNICODE = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
const BARS_ASCII = ["_", ".", "-", "=", "=", "+", "#", "#"];

/** Cells of the level meter that fit: 8, fewer in a narrow window. */
export function meterWidth(width: number): number {
  return width < 50 ? 5 : 8;
}

export function meterText(levels: readonly number[], cells: number, ascii: boolean): string {
  const bars = ascii ? BARS_ASCII : BARS_UNICODE;
  const shown = levels.slice(-cells);
  return shown
    .map((v) => bars[Math.max(0, Math.min(bars.length - 1, Math.round(v * (bars.length - 1))))])
    .join("");
}

/**
 * The compact voice row above the composer: listening with a level meter, transcribing, setup
 * progress, or the last error. Plain and screen-reader output gets no row (the app announces
 * "Listening" and "Done" as lines instead).
 */
export function voiceRows(voice: VoiceUiState | undefined, ctx: RenderCtx, plain: boolean): Line[] {
  if (!voice || plain) return [];
  const wave = voice.wave;
  if (!wave) return voiceTextRows(voice, ctx);
  // The waveform sits right above one hint row. The pair stays reserved through the whole
  // exit (so the composer moves once, at the end) and the hint fades with the line.
  const waveRows = renderVoiceWave(wave, ctx);
  // Done, or the window is too small for the wave: nothing, or the hint row alone.
  if (waveRows.length === 0 && waveDone(wave)) return voice.error ? voiceTextRows(voice, ctx) : [];
  const fit = (line: Line): Line => {
    const room = Math.max(10, ctx.width - 2);
    return stringWidth(line.map((s) => s.text).join("")) > room ? truncateLine(line, room) : line;
  };
  let hint: Line[];
  const label = waveLabel(wave);
  if (voice.phase === "idle" && voice.error) hint = voiceTextRows(voice, ctx);
  else if (label === "cancelled") hint = [fit([{ text: "  Cancelled", style: "text.muted" }])];
  else if (voice.phase === "idle" || label === "transcribing") {
    hint = voiceTextRows({ ...voice, phase: "transcribing" }, ctx);
  } else hint = voiceTextRows(voice, ctx);
  const k = waveLine(wave);
  const depth = ctx.caps.colorDepth;
  const faded =
    k < 0.999
      ? hint.map((l) =>
          l.map((sp) => ({ ...sp, style: fadeStyle(sp.style ?? "text", k, depth) as string })),
        )
      : hint;
  return [...waveRows, ...faded];
}

function voiceTextRows(voice: VoiceUiState, ctx: RenderCtx): Line[] {
  const ascii = ctx.caps.unicode === "ascii";
  const room = Math.max(10, ctx.width - 2);
  const dot = ascii ? "*" : "●";
  const sep = ascii ? " | " : " · ";
  const fit = (line: Line): Line =>
    stringWidth(line.map((s) => s.text).join("")) > room ? truncateLine(line, room) : line;

  if (voice.error && voice.phase === "idle") {
    const mark = ascii ? "x" : "✗";
    return [
      fit([
        { text: `  ${mark} `, style: "error" },
        { text: voice.error.title, style: "error" },
        ...(voice.error.hint ? [{ text: `${sep}${voice.error.hint}`, style: "text.subtle" }] : []),
      ]),
    ];
  }
  switch (voice.phase) {
    case "starting":
      return [fit([{ text: `  ${dot} Starting the microphone`, style: "text.subtle" }])];
    case "listening": {
      const row: Line = [
        { text: `  ${dot} `, style: "status.segment.ctx.crit" },
        { text: "Listening", style: "text" },
      ];
      if (voice.levels.length > 0 && !voice.wave) {
        row.push(
          { text: "  " },
          { text: meterText(voice.levels, meterWidth(ctx.width), ascii), style: "accent" },
        );
      }
      if (ctx.width >= 44) {
        const hint = voice.mode === "hold" ? "release to stop" : "Ctrl+Space to stop";
        row.push({ text: voice.wave ? `${sep}${hint}` : `  ${hint}`, style: "text.subtle" });
      }
      if (ctx.width >= 66) row.push({ text: `${sep}Esc cancels`, style: "text.subtle" });
      return [fit(row)];
    }
    case "transcribing":
      return [
        fit([
          {
            text: `  ${ascii ? "..." : "◌"} Transcribing${ascii ? "..." : "…"}`,
            style: "text.subtle",
          },
        ]),
      ];
    case "setup": {
      const p = voice.progress;
      if (!p) return [];
      const row: Line = [{ text: `  ${p.text}`, style: "text" }];
      if (p.cancellable) row.push({ text: `${sep}Esc cancels`, style: "text.subtle" });
      return [fit(row)];
    }
    default:
      return [];
  }
}
