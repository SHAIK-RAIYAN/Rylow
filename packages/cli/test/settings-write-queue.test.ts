import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { expect, it } from "vitest";
import { updateUserSettings } from "../src/runtime/settings-io.js";

it("quick successive settings writes never corrupt the file and the last one wins (P12)", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-sq-"));
  try {
    const themes = ["nord", "tokyo-night", "solarized-dark", "light", "dark"];
    const results = await Promise.all(
      themes.map((t) => updateUserSettings({ ui: { theme: t } }, home)),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    const saved = JSON.parse(await fs.readFile(path.join(home, "settings.json"), "utf8"));
    expect(saved.ui.theme).toBe("dark");
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
