import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSettings, parseJsonc } from "../src/settings/index.js";

describe("parseJsonc (P03-T06)", () => {
  it("leaves commas and brackets inside strings alone", () => {
    expect(parseJsonc('{"a": "x,}"}')).toEqual({ a: "x,}" });
    expect(parseJsonc('{"a": "[1, ]", "b": ",]"}')).toEqual({ a: "[1, ]", b: ",]" });
  });

  it("strips trailing commas before comments and closing brackets", () => {
    expect(parseJsonc('{"a": [1, 2, ], // c\n "b": 1, /* x */ }')).toEqual({ a: [1, 2], b: 1 });
  });

  it("keeps line numbers accurate across block comments", () => {
    expect(() => parseJsonc('{\n/* a\nb\n*/\n"b" 2\n}')).toThrow(/line 5/);
  });
});

describe("loadSettings error handling (P03-T06)", () => {
  let home: string;
  let root: string;
  const managedPath = () => path.join(home, "managed-settings.json");

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-settings-home-"));
    root = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-settings-root-"));
    await fs.mkdir(path.join(root, ".rylow"), { recursive: true });
  });
  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  const load = () =>
    loadSettings({ workspaceRoot: root, homeDir: home, env: {}, managedPath: managedPath() });

  it("skips a broken user file with one warning and still applies the project file", async () => {
    await fs.writeFile(path.join(home, "settings.json"), '{ "model": { "main": "x/y" ', "utf8");
    await fs.writeFile(
      path.join(root, ".rylow", "settings.json"),
      JSON.stringify({ ui: { theme: "nord" } }),
      "utf8",
    );
    const { settings, warnings } = await load();
    expect(settings.ui.theme).toBe("nord");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/settings\.json is invalid JSON/);
    expect(warnings[0]).toContain("ignored");
  });

  it("drops only the invalid key, keeping the rest of the layer", async () => {
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({
        model: { main: "google/gemini-2.5-flash" },
        permissions: { mode: "turbo" },
        ui: { theme: "nord" },
      }),
      "utf8",
    );
    const { settings, warnings } = await load();
    expect(settings.model.main).toBe("google/gemini-2.5-flash");
    expect(settings.ui.theme).toBe("nord");
    expect(settings.permissions.mode).toBe("auto-edit"); // schema default, not "turbo"
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("permissions.mode");
  });

  it("drops an invalid RYLOW_MODE with a warning", async () => {
    const { settings, warnings } = await loadSettings({
      workspaceRoot: root,
      homeDir: home,
      env: { RYLOW_MODE: "turbo", RYLOW_THEME: "nord" },
      managedPath: managedPath(),
    });
    expect(settings.ui.theme).toBe("nord");
    expect(warnings.some((w) => w.includes("permissions.mode"))).toBe(true);
  });

  it("fails closed on an unparseable managed file", async () => {
    await fs.writeFile(managedPath(), "{ not json", "utf8");
    await expect(load()).rejects.toMatchObject({ code: "SETTINGS_MANAGED_INVALID" });
  });

  it("fails closed on a managed file with invalid values", async () => {
    await fs.writeFile(managedPath(), JSON.stringify({ permissions: { mode: "turbo" } }), "utf8");
    await expect(load()).rejects.toMatchObject({ code: "SETTINGS_MANAGED_INVALID" });
  });

  it("still applies a valid managed file over user settings", async () => {
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({ permissions: { mode: "yolo" }, ui: { theme: "x" } }),
      "utf8",
    );
    await fs.writeFile(managedPath(), JSON.stringify({ permissions: { mode: "ask" } }), "utf8");
    const { settings } = await load();
    expect(settings.permissions.mode).toBe("ask");
  });
});

describe("settings warnings name the line (P03-T06)", () => {
  it("reports the line of a JSON syntax error", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-settings-line-"));
    try {
      await fs.writeFile(path.join(home, "settings.json"), '{\n"ui": {\n"theme" "x"\n}\n}', "utf8");
      const { warnings } = await loadSettings({
        workspaceRoot: home,
        homeDir: home,
        env: {},
        managedPath: path.join(home, "none.json"),
      });
      expect(warnings[0]).toContain("is invalid JSON (line 3)");
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
  });
});
