import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_SETTINGS, getSettingsJsonSchema } from "@rylow/protocol";
import { DEFAULT_SLASH_COMMANDS } from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { COMMAND_REGISTRY } from "../src/commands/registry.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

interface Render {
  renderSlashTable(items: unknown): string;
  renderCliTable(registry: unknown): string;
  renderSettingsTable(schema: unknown, defaults: unknown): string;
  extractBlock(text: string, name: string): string | undefined;
}

describe("guide/*.md generated tables", () => {
  it("match the code (run `npm run gen:guide` when this fails)", async () => {
    const r = (await import(
      pathToFileURL(path.join(root, "scripts", "guide-render.mjs")).href
    )) as Render;
    const usage = fs.readFileSync(path.join(root, "guide", "USAGE.md"), "utf8");
    const config = fs.readFileSync(path.join(root, "guide", "CONFIG.md"), "utf8");
    expect(r.extractBlock(usage, "slash-commands")).toBe(
      r.renderSlashTable(DEFAULT_SLASH_COMMANDS),
    );
    expect(r.extractBlock(usage, "cli-commands")).toBe(r.renderCliTable(COMMAND_REGISTRY));
    expect(r.extractBlock(config, "settings")).toBe(
      r.renderSettingsTable(getSettingsJsonSchema(), DEFAULT_SETTINGS),
    );
  });
});
