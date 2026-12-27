import type { CommandContext, SlashCommandResult } from "./shared.js";

const USAGE = "Usage: /voice [on | off | setup | status | raw]";

/** /voice: turn voice input on or off, set it up, show its status, or undo a correction. */
export async function handleVoiceCommand(
  ctx: CommandContext,
): Promise<SlashCommandResult | undefined> {
  if (ctx.command !== "/voice") return undefined;
  const voice = ctx.state.voiceController;
  if (!voice) return { handled: true, message: "Voice input is not available here." };
  const sub = ctx.args[0]?.toLowerCase();

  switch (sub) {
    case undefined:
    case "on":
    case "off": {
      const want = sub === "on" ? true : sub === "off" ? false : !voice.enabled;
      return { handled: true, message: await voice.setEnabled(want) };
    }
    case "setup":
      return {
        handled: true,
        message: await voice.setup({ enable: true, yes: ctx.args[1]?.toLowerCase() === "yes" }),
      };
    case "status": {
      await voice.refreshStatus();
      return { handled: true, message: voice.statusLines().join("\n") };
    }
    case "raw":
      return {
        handled: true,
        message: voice.restoreRaw()
          ? "Back to what you said."
          : "Nothing to undo. Ctrl+Z works for 5 seconds after talking.",
      };
    default:
      return { handled: true, message: USAGE };
  }
}
