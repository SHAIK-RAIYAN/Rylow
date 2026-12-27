import * as fs from "node:fs/promises";
import * as path from "node:path";
import { PolicyEngine } from "@rylow/core";
import type { InputEvent } from "@rylow/tui";
import { describe, expect, it, vi } from "vitest";
import {
  createSettingsService,
  describeUpdate,
  executeUpdateSettings,
  matchOptions,
  optionsOf,
  registerOption,
  SECTIONS,
  SettingsView,
  unregisterOption,
  updateSettingsContract,
} from "../src/interactive/settings/index.js";
import { modelDenial } from "../src/interactive/settings/service.js";
import { readSettingsFile, readUserSettings } from "../src/runtime/settings-io.js";
import { useHarness } from "./commands/harness.js";

const h = useHarness();

const press = (text: string): InputEvent => ({
  type: "key",
  key: "char",
  text,
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  kind: "press",
});
const key = (k: string): InputEvent =>
  ({ ...press(""), key: k, text: undefined }) as unknown as InputEvent;

async function setup(extra: Record<string, unknown> = {}) {
  const rt = await h.boot();
  const themes: string[] = [];
  const st = h.stateFor(rt, [], {
    theme: rt.theme,
    setTheme: (n: string) => {
      themes.push(n);
      return true;
    },
    ...extra,
  } as never);
  st.status.model = st.model;
  const settings = rt.settings;
  const service = createSettingsService({
    state: st,
    settings,
    workspaceRoot: rt.workspaceRoot,
    rylowHome: h.home(),
    runCommand: async () => undefined,
    openFile: async () => undefined,
    readText: async () => null,
    invalidate: () => undefined,
  });
  return { rt, st, settings, service, themes };
}

describe("settings service: validation", () => {
  it("refuses a value the schema rejects, with one short line", async () => {
    const { service } = await setup();
    const bad = await service.apply([{ key: "ui.colors.accent", value: "red" }], "user", "user");
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("Accent color");
    expect(bad.message).not.toContain("\n");
    const range = await service.apply([{ key: "context.compactAt", value: "99" }], "user", "user");
    expect(range.ok).toBe(false);
    expect(range.message).toContain("at most");
    const enumBad = await service.apply([{ key: "ui.screen", value: "tiny" }], "user", "user");
    expect(enumBad.message).toContain("fullscreen");
    const unknown = await service.apply([{ key: "nope.nothing", value: 1 }], "user", "user");
    expect(unknown.message).toContain("Unknown");
    // Nothing was written by any of them.
    expect(await readUserSettings(h.home())).toEqual({});
  });

  it("checks every change before any is applied", async () => {
    const { service, settings } = await setup();
    const res = await service.apply(
      [
        { key: "ui.mouse", value: false },
        { key: "ui.screen", value: "tiny" },
      ],
      "user",
      "user",
    );
    expect(res.ok).toBe(false);
    expect(settings.ui.mouse).toBe(true);
  });

  it("converts percent text and saves a fraction", async () => {
    const { service, settings } = await setup();
    const res = await service.apply([{ key: "context.compactAt", value: "70" }], "user", "user");
    expect(res.ok).toBe(true);
    expect(settings.context.compactAt).toBe(0.7);
    expect((await readUserSettings(h.home())).context).toEqual({ compactAt: 0.7 });
  });
});

describe("settings service: apply, scope, reset", () => {
  it("applies live and saves in the user file", async () => {
    const { service, settings, st, themes } = await setup();
    const res = await service.apply([{ key: "ui.theme", value: "light" }], "user", "user");
    expect(res.ok).toBe(true);
    expect(themes).toEqual(["light"]);
    expect(st.theme).toBe("light");
    expect(settings.ui.theme).toBe("light");
    expect((await readUserSettings(h.home())).ui).toEqual({ theme: "light" });
  });

  it("the mode changes the status line and refreshes the prompt", async () => {
    const refresh = vi.fn(async () => undefined);
    const { service, st } = await setup({ refreshPrompt: refresh });
    const res = await service.apply([{ key: "permissions.mode", value: "plan" }], "user", "user");
    expect(res.ok).toBe(true);
    expect(st.mode).toBe("plan");
    expect(st.status.mode).toBe("plan");
    expect(refresh).toHaveBeenCalled();
  });

  it("yolo needs allowYolo first, and turning it off leaves yolo", async () => {
    const { service, st } = await setup();
    const refused = await service.apply(
      [{ key: "permissions.mode", value: "yolo" }],
      "user",
      "user",
    );
    expect(refused.ok).toBe(false);
    await service.apply([{ key: "permissions.allowYolo", value: true }], "user", "user");
    expect(st.allowYolo).toBe(true);
    await service.apply([{ key: "permissions.mode", value: "yolo" }], "user", "user");
    expect(st.mode).toBe("yolo");
    await service.apply([{ key: "permissions.allowYolo", value: false }], "user", "user");
    expect(st.mode).toBe("ask");
  });

  it("this folder only writes .rylow/settings.json and refuses user-only keys", async () => {
    const { service, rt } = await setup();
    const ok = await service.apply([{ key: "ui.mouse", value: false }], "project", "user");
    expect(ok.ok).toBe(true);
    const file = path.join(rt.workspaceRoot, ".rylow", "settings.json");
    expect((await readSettingsFile(file)).ui).toEqual({ mouse: false });
    expect(await readUserSettings(h.home())).toEqual({});
    const no = await service.apply(
      [{ key: "permissions.allowYolo", value: true }],
      "project",
      "user",
    );
    expect(no.ok).toBe(false);
    expect(no.message).toContain("all folders");
  });

  it("reset puts a section back to its defaults in the file and in memory", async () => {
    const { service, settings, themes } = await setup();
    await service.apply(
      [
        { key: "ui.theme", value: "nord" },
        { key: "ui.mouse", value: false },
      ],
      "user",
      "user",
    );
    const res = await service.reset("look", "user");
    expect(res.ok).toBe(true);
    expect(settings.ui.mouse).toBe(true);
    expect(settings.ui.theme).toBe("auto");
    expect(themes.at(-1)).toBe("auto");
    const saved = await readUserSettings(h.home());
    expect(saved.ui).toEqual({});
  });
});

describe("update_settings tool", () => {
  it("is a one-step R1 tool whose description says when to use it", () => {
    expect(updateSettingsContract.name).toBe("update_settings");
    expect(updateSettingsContract.risk).toBe("R1");
    expect(updateSettingsContract.description).toMatch(/explicitly asks/);
  });

  it("applies live through the same service", async () => {
    const { service, settings, themes } = await setup();
    const res = await executeUpdateSettings(
      { changes: [{ key: "ui.theme", value: "light" }], reason: "asked" },
      service,
    );
    expect(res.ok).toBe(true);
    expect(res.data?.applied).toEqual([{ key: "ui.theme", from: "auto", to: "light" }]);
    expect(settings.ui.theme).toBe("light");
    expect(themes).toEqual(["light"]);
  });

  it("refuses keys, permissions, rules and unknown settings", async () => {
    const { service, settings } = await setup();
    for (const key of [
      "keys.openai",
      "providers.openai.apiKeyEnv",
      "credentials.token",
      "secrets.x",
      "permissions.allowYolo",
      "permissions.rules",
      "permissions.mode",
      "permissions.allowSecretRead",
      "sandbox.enabled",
      "model.main",
      "mcp.servers",
    ]) {
      const res = await executeUpdateSettings(
        { changes: [{ key, value: "x" }], reason: "try" },
        service,
      );
      expect(res.ok, key).toBe(false);
      expect(res.code).toBe("SETTINGS_REJECTED");
    }
    expect(settings.permissions.allowYolo).toBe(false);
    expect(await readUserSettings(h.home())).toEqual({});
  });

  it("the denylist reads the same without the registry", () => {
    expect(modelDenial("keys.anthropic", undefined)).toContain("Keys");
    expect(modelDenial("permissions.rules", undefined)).toContain("Permissions");
    expect(modelDenial("ui.theme", undefined)).toContain("Unknown");
  });

  it("a card lists key old to new, and says why a change is refused", async () => {
    const { service } = await setup();
    const card = describeUpdate(
      {
        changes: [
          { key: "ui.theme", value: "light" },
          { key: "ui.mouse", value: false },
        ],
        reason: "asked",
      },
      service,
    );
    expect(card.rows).toEqual(["Theme: auto → light", "Mouse wheel: On → Off"]);
    const refused = describeUpdate(
      { changes: [{ key: "permissions.mode", value: "yolo" }], reason: "x" },
      service,
    );
    expect(refused.refused).toContain("Permissions");
  });

  it("always asks, in every mode that allows it at all", () => {
    const engine = new PolicyEngine();
    for (const mode of ["ask", "auto-edit", "auto", "yolo"] as const) {
      const d = engine.evaluate({
        tool: "update_settings",
        args: { changes: [{ key: "ui.theme", value: "light" }], reason: "x" },
        risk: "R1",
        mode,
        allowYolo: true,
        workspace: { root: "/w", trusted: true },
        // A stored "allow" rule cannot approve it in advance.
        rules: [{ effect: "allow", tool: "update_settings", scope: "user" }],
      });
      expect(d.effect, mode).toBe("ask");
    }
    const plan = engine.evaluate({
      tool: "update_settings",
      risk: "R1",
      mode: "plan",
      workspace: { root: "/w", trusted: true },
    });
    expect(plan.effect).toBe("deny");
  });
});

describe("settings registry", () => {
  it("has the seven sections, and a Voice section with its rows", async () => {
    const { service } = await setup();
    expect(SECTIONS.map((s) => s.label)).toEqual([
      "Model",
      "Voice",
      "Look",
      "Permissions",
      "Keys",
      "Context",
      "Advanced",
    ]);
    const voice = optionsOf("voice", service.env());
    expect(voice.map((o) => o.label)).toEqual([
      "Voice input",
      "Hold to talk",
      "Engine",
      "Quality",
      "Language",
      "Microphone",
      "My words",
      "Fix spoken code",
      "Deepgram key",
      "Voice status",
      "Voice models",
    ]);
    expect(voice.some((o) => o.disabled)).toBe(false);
  });

  it("a registered option shows up in its section and in search, and saves", async () => {
    const { service, settings } = await setup();
    registerOption({
      id: "web.allowKeylessSearch",
      section: "voice",
      label: "Test voice toggle",
      hint: "Test only.",
      kind: "bool",
      key: "web.allowKeylessSearch",
      keywords: "zebra",
    });
    expect(optionsOf("voice", service.env()).map((o) => o.label)).toContain("Test voice toggle");
    expect(matchOptions("zebra", service.env())[0]?.label).toBe("Test voice toggle");
    const res = await service.apply(
      [{ key: "web.allowKeylessSearch", value: false }],
      "user",
      "user",
    );
    expect(res.ok).toBe(true);
    expect(settings.web.allowKeylessSearch).toBe(false);
    unregisterOption("web.allowKeylessSearch");
    expect(optionsOf("voice", service.env()).map((o) => o.label)).not.toContain(
      "Test voice toggle",
    );
  });
});

function viewFor(service: ReturnType<typeof createSettingsService>, extra = {}) {
  const closed = vi.fn();
  const view = new SettingsView({
    service,
    readText: async () => null,
    runCommand: async () => undefined,
    openFile: async () => undefined,
    keyStatuses: async () => new Map([["openai", "connected" as const]]),
    onClose: closed,
    invalidate: () => undefined,
    ...extra,
  });
  return { view, closed };
}

const idle = (v: SettingsView) => vi.waitFor(() => expect(v.isBusy).toBe(false));
const text = (v: SettingsView, w: number, hgt: number) =>
  v.render(w, hgt).lines.map((l) => l.map((s) => s.text).join(""));

describe("settings view", () => {
  it("draws sections left and options right at 100 columns, exactly as tall as asked", async () => {
    const { service } = await setup();
    const { view } = viewFor(service);
    const rows = text(view, 100, 30);
    expect(rows).toHaveLength(30);
    expect(rows[0]).toContain("Settings");
    expect(rows[0]).toContain("This folder only");
    expect(rows[2]).toContain("Model");
    expect(rows.some((r) => /Effort\s+model default/.test(r))).toBe(true);
  });

  it("is one drill-in list below 70 columns", async () => {
    const { service } = await setup();
    const { view } = viewFor(service);
    const rows = text(view, 50, 20);
    expect(rows.every((r) => r.length <= 50)).toBe(true);
    expect(rows.join("\n")).not.toContain("│");
    expect(rows[2]).toContain("Model");
    view.handleInput(key("down"));
    view.handleInput(key("down"));
    view.handleInput(key("enter"));
    const look = text(view, 50, 20).join("\n");
    expect(look).toContain("Theme");
    expect(look).not.toContain("Permissions");
    view.handleInput(key("escape"));
    expect(text(view, 50, 20)[4]).toContain("Look");
  });

  it("toggles a switch with Space and Enter and saves it", async () => {
    const { service, settings } = await setup();
    const { view } = viewFor(service);
    view.jumpTo("mouse");
    view.handleInput(press(" "));
    await vi.waitFor(() => expect(settings.ui.mouse).toBe(false));
    await idle(view);
    view.handleInput(key("enter"));
    await vi.waitFor(() => expect(settings.ui.mouse).toBe(true));
  });

  it("an enum opens a choice list; theme previews while moving and goes back on Esc", async () => {
    const { service, themes, settings } = await setup();
    const { view } = viewFor(service);
    view.jumpTo("theme");
    view.handleInput(key("enter"));
    expect(text(view, 100, 30).join("\n")).toContain("catppuccin-mocha");
    view.handleInput(key("down"));
    view.handleInput(key("down"));
    // Auto first, then the dark themes (dark, oled ...), then the light ones.
    await vi.waitFor(() => expect(themes.at(-1)).toBe("oled"));
    view.handleInput(key("escape"));
    await vi.waitFor(() => expect(themes.at(-1)).toBe("auto"));
    expect(settings.ui.theme).toBe("auto");
    // Pick one for real.
    view.handleInput(key("enter"));
    view.handleInput(key("down"));
    view.handleInput(key("enter"));
    await vi.waitFor(() => expect(settings.ui.theme).toBe("dark"));
    await vi.waitFor(async () =>
      expect((await readUserSettings(h.home())).ui).toEqual({ theme: "dark" }),
    );
  });

  it("the theme list is grouped Dark and Light, with a color swatch per theme", async () => {
    const { service } = await setup();
    const { view } = viewFor(service);
    view.jumpTo("theme");
    view.handleInput(key("enter"));
    const rows = text(view, 100, 44);
    const at = (label: string) => rows.findIndex((r) => r.includes(label));
    const heading = (name: string) => rows.findIndex((r) => r.split("│")[1]?.trim() === name);
    expect(heading("Auto")).toBeGreaterThan(-1);
    expect(heading("Dark")).toBeGreaterThan(heading("Auto"));
    expect(heading("Light")).toBeGreaterThan(heading("Dark"));
    expect(heading("Accessible")).toBeGreaterThan(heading("Light"));
    // Light themes sit under the Light heading, dark ones above it.
    expect(at("catppuccin-latte")).toBeGreaterThan(heading("Light"));
    expect(at("catppuccin-mocha")).toBeLessThan(heading("Light"));
    expect(at("high-contrast")).toBeGreaterThan(heading("Accessible"));
    // A swatch row: six dots drawn after the theme name, on that theme's own background.
    const line = view.render(100, 44).lines.find((l) =>
      l
        .map((sp) => sp.text)
        .join("")
        .includes("nord"),
    ) as Line;
    expect(line.filter((sp) => sp.text === "● ")).toHaveLength(6);
    expect(
      line.some((sp) => sp.style?.startsWith("fg=#") && sp.style.includes("+bg=#2e3440")),
    ).toBe(true);
  });

  it("a number uses the text box and shows one-line errors", async () => {
    const { service, settings } = await setup();
    const answers = ["abc", "7"];
    const { view } = viewFor(service, { readText: async () => answers.shift() ?? null });
    view.jumpTo("fix attempts");
    view.handleInput(key("enter"));
    await vi.waitFor(() => expect(view.message?.kind).toBe("error"));
    expect(view.message?.text).toContain("number");
    view.handleInput(key("enter"));
    await vi.waitFor(() => expect(settings.checks.maxFixAttempts).toBe(7));
  });

  it("'/' filters across sections; Esc leaves search, Esc again closes", async () => {
    const { service } = await setup();
    const { view, closed } = viewFor(service);
    view.handleInput(press("/"));
    for (const c of "yolo") view.handleInput(press(c));
    expect(view.options()[0]?.id).toBe("permissions.allowYolo");
    expect(text(view, 100, 30)[0]).toContain("/yolo");
    view.handleInput(key("escape"));
    expect(view.searching).toBe(false);
    expect(closed).not.toHaveBeenCalled();
    view.handleInput(key("escape"));
    expect(closed).toHaveBeenCalled();
  });

  it("jumpTo finds the first match, or says nothing matches", async () => {
    const { service } = await setup();
    const { view } = viewFor(service);
    expect(view.jumpTo("shorten chat")).toBe(true);
    expect(view.selected()?.id).toBe("context.compactAt");
    expect(view.jumpTo("zzzzzz")).toBe(false);
    expect(view.message?.text).toContain("zzzzzz");
  });

  it("Tab switches to this folder only and saves into the folder file", async () => {
    const { service, rt } = await setup();
    const { view } = viewFor(service);
    view.handleInput(key("tab"));
    expect(text(view, 100, 30)[0]).toContain("[x] This folder only");
    view.jumpTo("mouse");
    view.handleInput(press(" "));
    const file = path.join(rt.workspaceRoot, ".rylow", "settings.json");
    await vi.waitFor(async () =>
      expect((await readSettingsFile(file)).ui).toEqual({ mouse: false }),
    );
  });

  it("shows the yolo warning while that row is selected", async () => {
    const { service } = await setup();
    const { view } = viewFor(service);
    view.jumpTo("yolo");
    expect(text(view, 100, 30).join("\n")).toMatch(/Yolo runs every action with no approval/);
  });

  it("Keys shows status only and never a key value", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-super-secret-value-123");
    const { service } = await setup();
    const { view } = viewFor(service);
    await new Promise((r) => setTimeout(r, 20));
    view.jumpTo("openai");
    const screen = text(view, 100, 30).join("\n");
    expect(screen).toMatch(/OpenAI\s+connected/);
    expect(screen).not.toContain("sk-super-secret");
    vi.unstubAllEnvs();
  });

  it("a key row runs /connect for that provider; remove runs /logout", async () => {
    const { service } = await setup();
    const ran: string[] = [];
    const { view } = viewFor(service, {
      runCommand: async (c: string) => {
        ran.push(c);
        return "ok";
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    view.jumpTo("openai");
    view.handleInput(key("enter"));
    await idle(view);
    view.handleInput(key("enter"));
    await vi.waitFor(() => expect(ran).toEqual(["/connect openai"]));
    await idle(view);
    view.handleInput(key("enter"));
    await idle(view);
    view.handleInput(key("down"));
    view.handleInput(key("enter"));
    await vi.waitFor(() => expect(ran).toEqual(["/connect openai", "/logout openai"]));
  });

  it("the voice rows read the settings, and voice starts off", async () => {
    const { service } = await setup();
    const { view } = viewFor(service);
    view.jumpTo("voice input");
    const screen = text(view, 100, 30).join("\n");
    expect(screen).toMatch(/Voice input\s+Off/);
    expect(screen).toMatch(/Hold to talk\s+On/);
    expect(screen).toMatch(/Engine\s+Local \(free\)/);
    expect(screen).toMatch(/Quality\s+Standard/);
  });

  it("rules open a read-only list with the file to edit", async () => {
    const { service, settings } = await setup();
    settings.permissions.rules = [
      { effect: "deny", tool: "shell", pattern: "rm *", scope: "user" },
    ];
    const { view } = viewFor(service);
    view.jumpTo("deny rules");
    view.handleInput(key("enter"));
    const screen = text(view, 100, 30).join("\n");
    expect(screen).toContain("deny  shell rm *");
    expect(screen).toContain("settings.json");
  });

  it("opens the settings file in the editor, and a reset needs a confirm", async () => {
    const { service, settings } = await setup();
    const opened: string[] = [];
    const { view } = viewFor(service, {
      openFile: async (f: string) => {
        opened.push(f);
        return undefined;
      },
    });
    view.jumpTo("user file");
    view.handleInput(key("enter"));
    await vi.waitFor(() => expect(opened[0]).toContain("settings.json"));

    await service.apply([{ key: "ui.mouse", value: false }], "user", "user");
    view.jumpTo("reset a section");
    view.handleInput(key("enter"));
    await idle(view);
    expect(text(view, 100, 30).join("\n")).toContain("Reset which section?");
    // Sections with something to reset: Model, Voice, Look...
    view.handleInput(key("down"));
    view.handleInput(key("down"));
    view.handleInput(key("enter"));
    await idle(view);
    expect(text(view, 100, 30).join("\n")).toMatch(/Reset Look for all folders?/);
    // The first answer is "No": nothing changes.
    view.handleInput(key("enter"));
    await idle(view);
    expect(settings.ui.mouse).toBe(false);
    // Asking again and choosing Yes resets it.
    view.jumpTo("reset a section");
    view.handleInput(key("enter"));
    await idle(view);
    view.handleInput(key("down"));
    view.handleInput(key("down"));
    view.handleInput(key("enter"));
    await idle(view);
    view.handleInput(key("down"));
    view.handleInput(key("enter"));
    await vi.waitFor(() => expect(settings.ui.mouse).toBe(true));
  });
});

describe("settings files", () => {
  it("writes are queued and leave a valid file", async () => {
    const { service } = await setup();
    await Promise.all([
      service.apply([{ key: "ui.mouse", value: false }], "user", "user"),
      service.apply([{ key: "ui.ascii", value: true }], "user", "user"),
      service.apply([{ key: "context.compactAt", value: "60" }], "user", "user"),
    ]);
    const raw = await fs.readFile(path.join(h.home(), "settings.json"), "utf8");
    const saved = JSON.parse(raw);
    expect(saved.ui).toEqual({ mouse: false, ascii: true });
    expect(saved.context).toEqual({ compactAt: 0.6 });
  });
});

describe("a failing live hook (UX4-UI-03)", () => {
  it("puts the running settings back and saves nothing", async () => {
    const { service, settings } = await setup();
    const was = settings.web.allowKeylessSearch;
    registerOption({
      id: "web.allowKeylessSearch",
      section: "voice",
      label: "Failing toggle",
      hint: "Test only.",
      kind: "bool",
      key: "web.allowKeylessSearch",
      live: async (_host, value) => {
        if (value !== was) throw new Error("hook failed");
      },
    });
    try {
      const res = await service.apply(
        [{ key: "web.allowKeylessSearch", value: !was }],
        "user",
        "user",
      );
      expect(res.ok).toBe(false);
      expect(res.message).toContain("hook failed");
      expect(settings.web.allowKeylessSearch).toBe(was);
      expect(await readUserSettings(h.home())).toEqual({});
    } finally {
      unregisterOption("web.allowKeylessSearch");
    }
  });
});

describe("file rows (UX4-UI-06)", () => {
  it("shows ~ only for a path inside the home folder, not a sibling that shares its prefix", async () => {
    const os = await import("node:os");
    const { service } = await setup();
    const env = { ...service.env(), userFile: `${os.homedir()}-other${path.sep}settings.json` };
    const row = optionsOf("advanced", env).find((o) => o.id === "files.user");
    expect(row?.value?.(env)).not.toContain("~");
    const inside = { ...env, userFile: path.join(os.homedir(), ".rylow", "settings.json") };
    expect(row?.value?.(inside)).toBe("~/.rylow/settings.json");
  });
});
