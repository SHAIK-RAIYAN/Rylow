import os from "node:os";
import path from "node:path";

/**
 * Where models live: %LOCALAPPDATA%\rylow\models, ~/Library/Caches/rylow/models,
 * $XDG_CACHE_HOME/rylow/models (else ~/.cache/rylow/models).
 * `RYLOW_VOICE_MODELS_DIR` overrides all of them.
 */
export function modelsDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  const override = env.RYLOW_VOICE_MODELS_DIR;
  if (override) return path.resolve(override);
  if (platform === "win32") {
    const base = env.LOCALAPPDATA || path.win32.join(home, "AppData", "Local");
    return path.win32.join(base, "rylow", "models");
  }
  if (platform === "darwin") return path.posix.join(home, "Library", "Caches", "rylow", "models");
  const xdg = env.XDG_CACHE_HOME;
  const base = xdg?.startsWith("/") ? xdg : path.posix.join(home, ".cache");
  return path.posix.join(base, "rylow", "models");
}
