import { type Line, type RenderCtx, renderVoiceWave, stringWidth, truncateLine } from "@rylow/tui";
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
  const rows = voiceTextRows(voice, ctx);
  // The waveform sits right above the text row (and stays alone for its short collapse).
  return voice.wave ? [...renderVoiceWave(voice.wave, ctx), ...rows] : rows;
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
