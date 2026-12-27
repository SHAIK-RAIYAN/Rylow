import { spawn } from "node:child_process";

export interface OpenBrowserOptions {
  platform?: NodeJS.Platform | undefined;
  spawnFn?: typeof spawn | undefined;
}

/** The program and argument list that opens a URL on this platform (never a shell string). */
export function browserCommand(
  url: string,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  if (platform === "darwin") return { command: "open", args: [url] };
  if (platform === "win32")
    return { command: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  return { command: "xdg-open", args: [url] };
}

/**
 * Opens a sign-in page in the default browser. Only http(s) addresses are opened.
 * Returns false when it could not start the opener; the caller shows the address instead.
 */
export function openBrowser(url: string, options: OpenBrowserOptions = {}): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const { command, args } = browserCommand(parsed.toString(), options.platform);
  try {
    const child = (options.spawnFn ?? spawn)(command, args, {
      stdio: "ignore",
      detached: true,
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
