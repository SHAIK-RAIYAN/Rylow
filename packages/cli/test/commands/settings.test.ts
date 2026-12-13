import { describe, expect, it } from "vitest";
import { executeSlashCommand } from "../../src/interactive/commands.js";
import { readUserSettings } from "../../src/runtime/settings-io.js";
import { useHarness } from "./harness.js";

const h = useHarness();

describe("/effort selector (P13)", () => {
  it("lists only the levels the model supports and persists the choice", async () => {
    const rt = await h.boot({ model: "anthropic/claude-opus-5-5" });
    const st = h.stateFor(rt, ["high"]);
    await executeSlashCommand("/effort", st);
    const ids = (st.opened[0]?.items ?? []).map((i) => String(i.id));
    expect(ids).toContain("high");
    expect(ids).not.toContain("provider default");
    expect(st.status.effort).toBe("high");
    expect((await readUserSettings(h.home())).model?.effort).toBe("high");
  });

  it("refuses with a clear message when the model has no effort levels", async () => {
    const rt = await h.boot({ model: "mock/echo" });
    const res = await executeSlashCommand("/effort", h.stateFor(rt, ["high"]));
    expect(res.message).toContain("not supported");
  });
});

describe("/settings (P13)", () => {
  it("shows the settings file path and the nine groups", async () => {
    const rt = await h.boot();
    const st = h.stateFor(rt, ["__none__"]);
    await executeSlashCommand("/settings", st);
    const first = st.opened[0];
    expect(first?.title).toContain("settings.json");
    expect((first?.items ?? []).map((i) => i.label)).toEqual([
      "Model",
      "Effort",
      "Mode",
      "Theme",
      "Colors",
      "Context",
      "Checks",
      "MCP",
      "Agents",
    ]);
  });

  it("Checks writes through updateUserSettings", async () => {
    const rt = await h.boot();
    const st = h.stateFor(rt, ["checks", "off"]);
    await executeSlashCommand("/settings", st);
    expect((await readUserSettings(h.home())).checks?.verifyAfterEdit).toBe(false);
  });

  it("Context compaction threshold is saved", async () => {
    const rt = await h.boot();
    await executeSlashCommand("/settings", h.stateFor(rt, ["context", "0.7"]));
    expect((await readUserSettings(h.home())).context?.compactAt).toBe(0.7);
  });

  it("Colors validates the hex and saves ui.colors", async () => {
    const rt = await h.boot();
    const bad = h.stateFor(rt, ["colors", "accent"], { openTextInput: async () => "red" });
    expect((await executeSlashCommand("/settings", bad)).message).toContain("not a color");
    const good = h.stateFor(rt, ["colors", "accent"], { openTextInput: async () => "#ff8800" });
    await executeSlashCommand("/settings", good);
    expect((await readUserSettings(h.home())).ui?.colors?.accent).toBe("#ff8800");
  });

  it("Mode group opens the mode selector (applies to the session)", async () => {
    const rt = await h.boot();
    const st = h.stateFor(rt, ["mode", "plan", "session"]);
    await executeSlashCommand("/settings", st);
    expect(st.mode).toBe("plan");
  });
});

describe("/theme live preview (P13)", () => {
  it("previews on highlight, restores on Esc, keeps and saves on Enter", async () => {
    const rt = await h.boot();
    const seen: string[] = [];
    const base = {
      theme: "dark",
      setTheme: (n: string) => {
        seen.push(n);
        return true;
      },
    };
    const cancelled = h.stateFor(rt, [], {
      ...base,
      openSelector: async (
        _t: string,
        _items: unknown,
        opts?: { onHighlight?: (i: { id: string }) => void },
      ) => {
        opts?.onHighlight?.({ id: "nord" });
        return null;
      },
    } as never);
    await executeSlashCommand("/theme", cancelled);
    expect(seen).toEqual(["nord", "dark"]);
    await expect(readUserSettings(h.home())).resolves.not.toHaveProperty("ui.theme");

    seen.length = 0;
    const chosen = h.stateFor(rt, [], {
      ...base,
      openSelector: async (
        _t: string,
        items: Array<{ id: string }>,
        opts?: { onHighlight?: (i: { id: string }) => void },
      ) => {
        opts?.onHighlight?.({ id: "nord" });
        return items.find((i) => i.id === "nord") ?? null;
      },
    } as never);
    await executeSlashCommand("/theme", chosen);
    expect((await readUserSettings(h.home())).ui?.theme).toBe("nord");
    expect(seen[0]).toBe("nord");
  });
});
