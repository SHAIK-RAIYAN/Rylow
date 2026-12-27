import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export type EditorResult = { ok: true; text: string } | { ok: false; error: string };

/** Splits an editor command ("code --wait", '"C:\\Program Files\\x\\ed.exe" -w') into words. */
export function splitCommand(command: string): string[] {
  const words: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const m of command.matchAll(re)) words.push(m[1] ?? m[2] ?? m[3] ?? "");
  return words;
}

/** $VISUAL, then $EDITOR, then notepad on Windows; undefined when nothing is configured. */
export function resolveEditor(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string[] | undefined {
  const configured = [env.VISUAL, env.EDITOR].find((v) => v && v.trim() !== "");
  if (configured) return splitCommand(configured);
  return platform === "win32" ? ["notepad"] : undefined;
}

export const NO_EDITOR_MESSAGE =
  "No editor found: set $VISUAL or $EDITOR (for example EDITOR=nano).";

/**
 * Opens `text` in the person's editor on a temp file and returns what they saved. The caller
 * has already released the terminal (the editor draws on it). The temp file is always removed.
 */
export async function editInExternalEditor(
  text: string,
  opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {},
): Promise<EditorResult> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const editor = resolveEditor(env, platform);
  if (!editor || editor.length === 0) return { ok: false, error: NO_EDITOR_MESSAGE };

  let dir: string;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-edit-"));
  } catch (err) {
    return { ok: false, error: `Could not create a temp file: ${(err as Error).message}` };
  }
  const file = path.join(dir, "prompt.md");
  try {
    fs.writeFileSync(file, text, { mode: 0o600 });
    const [cmd, ...args] = editor as [string, ...string[]];
    const outcome = await new Promise<{ code: number | null; error?: Error }>((resolve) => {
      // .cmd and .bat editors (code.cmd) only start through a shell on Windows.
      const useShell = platform === "win32";
      const child = useShell
        ? spawn([cmd, ...args].map((w) => (/\s/.test(w) ? `"${w}"` : w)).join(" "), [`"${file}"`], {
            stdio: "inherit",
            shell: true,
            env,
          })
        : spawn(cmd, [...args, file], { stdio: "inherit", env });
      child.once("error", (error) => resolve({ code: null, error }));
      child.once("exit", (code) => resolve({ code }));
    });
    if (outcome.error) {
      return {
        ok: false,
        error: `Could not start the editor "${editor.join(" ")}": ${outcome.error.message}`,
      };
    }
    if (outcome.code !== 0) {
      return {
        ok: false,
        error: `The editor exited with code ${outcome.code}; your prompt was left as it was.`,
      };
    }
    const edited = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    // Editors add a final newline; it is not part of the prompt.
    return { ok: true, text: edited.replace(/\n$/, "") };
  } catch (err) {
    return { ok: false, error: `Editing failed: ${(err as Error).message}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
