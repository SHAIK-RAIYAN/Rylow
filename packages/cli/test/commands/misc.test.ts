import * as fs from "node:fs/promises";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { executeSlashCommand, isBlockedWhileRunning } from "../../src/interactive/commands.js";
import { readUserSettings } from "../../src/runtime/settings-io.js";
import { useHarness } from "./harness.js";

const h = useHarness();

describe("/init (P13)", () => {
  it("never overwrites an existing AGENTS.md without a yes", async () => {
    const rt = await h.boot();
    const file = path.join(h.ws(), "AGENTS.md");
    await fs.writeFile(file, "# my own rules\n");

    const noSelector = await executeSlashCommand("/init", h.stateFor(rt));
    expect(noSelector.message).toContain("already exists");
    expect(await fs.readFile(file, "utf8")).toBe("# my own rules\n");

    const declined = h.stateFor(rt, ["no"]);
    await executeSlashCommand("/init", declined);
    expect(declined.opened[0]?.title).toContain("Overwrite");
    expect(await fs.readFile(file, "utf8")).toBe("# my own rules\n");

    await executeSlashCommand("/init", h.stateFor(rt, ["yes"]));
    expect(await fs.readFile(file, "utf8")).toContain("# AGENTS.md");
  });

  it("creates AGENTS.md when there is none", async () => {
    const rt = await h.boot();
    await executeSlashCommand("/init", h.stateFor(rt));
    const written = await fs.readFile(path.join(h.ws(), "AGENTS.md"), "utf8");
    // Nothing to detect in an empty folder: no guessed commands.
    expect(written).toContain("## Always");
    expect(written).not.toContain("## Commands");
    expect(written).not.toContain("npm");
  });
});

describe("/init write failure (UX4-UI-04)", () => {
  it("says so in one line instead of throwing", async () => {
    const rt = await h.boot();
    await fs.mkdir(path.join(h.ws(), "AGENTS.md"));
    const res = await executeSlashCommand("/init --force", h.stateFor(rt));
    expect(res.message).toContain("Could not write AGENTS.md");
  });
});

describe("/mcp add (P13)", () => {
  it("adds a tested preset to user settings", async () => {
    const rt = await h.boot();
    const res = await executeSlashCommand("/mcp add pg --preset postgres", h.stateFor(rt));
    expect(res.message).toContain("Added MCP server 'pg'");
    const saved = await readUserSettings(h.home());
    expect(saved.mcp?.servers?.pg).toBeDefined();
  });

  it("rejects an unknown preset and a bad name", async () => {
    const rt = await h.boot();
    expect(
      (await executeSlashCommand("/mcp add x --preset nope", h.stateFor(rt))).message,
    ).toContain("Unknown MCP preset");
    expect(
      (await executeSlashCommand("/mcp add ../evil --preset postgres", h.stateFor(rt))).message,
    ).toContain("not a valid server name");
  });
});

describe("commands that change state wait for the running turn (P13)", () => {
  it.each([
    "/new",
    "/resume",
    "/undo",
    "/compact",
    "/model",
    "/init",
    "/skills trust x",
    "/skills demo",
    "/mcp refresh",
    "/mcp add",
    "/memory add gotcha x",
    "/memory accept f1",
  ])("%s is blocked", (input) => {
    expect(isBlockedWhileRunning(input)).toBe(true);
  });

  it.each([
    "/help",
    "/skills",
    "/skills list",
    "/mcp",
    "/mcp status",
    "/memory",
    "/cost",
    "/theme",
  ])("%s is allowed", (input) => {
    expect(isBlockedWhileRunning(input)).toBe(false);
  });
});

describe("/help <command> (P13)", () => {
  it("shows the details of one command, with or without the slash", async () => {
    const rt = await h.boot();
    for (const input of ["/help model", "/help /model"]) {
      const res = await executeSlashCommand(input, h.stateFor(rt));
      expect(res.message).toContain("/model [id]");
      expect(res.message).toContain("Choose the AI model");
    }
    const unknown = await executeSlashCommand("/help nonsense", h.stateFor(rt));
    expect(unknown.message).toContain("Unknown help topic");
  });
});
