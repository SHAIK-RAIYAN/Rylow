import { DEFAULT_SLASH_COMMANDS } from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { COMMAND_ROUTES } from "../../src/cli.js";
import { getCompletions } from "../../src/commands/completion.js";
import { COMMAND_REGISTRY } from "../../src/commands/registry.js";
import { ROUTED_COMMANDS } from "../../src/interactive/commands.js";

describe("shell completion matches the real command set (P13)", () => {
  it("every completion entry is routable", () => {
    for (const name of Object.keys(COMMAND_REGISTRY)) {
      expect(name === "run" || name in COMMAND_ROUTES, `'${name}' has no handler`).toBe(true);
    }
  });

  it("every routed command (except the hidden __complete) is offered", () => {
    for (const name of Object.keys(COMMAND_ROUTES)) {
      if (name === "__complete") continue;
      expect(name in COMMAND_REGISTRY, `'${name}' is routed but not in completion`).toBe(true);
    }
    expect(getCompletions([])).toContain("run");
  });

  it("commands that never had handlers are gone", () => {
    const offered = getCompletions([]);
    for (const dead of ["agents", "config", "theme"]) expect(offered).not.toContain(dead);
  });

  it("slash autocomplete and the slash router list the same commands", () => {
    const offered = DEFAULT_SLASH_COMMANDS.map((c) => c.command);
    for (const cmd of offered)
      expect(ROUTED_COMMANDS, `${cmd} is offered but not routed`).toContain(cmd);
    for (const cmd of ROUTED_COMMANDS)
      expect(offered, `${cmd} is routed but not offered`).toContain(cmd);
  });
});
