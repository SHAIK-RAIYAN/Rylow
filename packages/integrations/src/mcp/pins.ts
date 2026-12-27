import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

/** Remembers the hash of every MCP tool the user has seen (rug pull defense). */
export interface McpToolPinStore {
  load(): Promise<Record<string, string>>;
  save(pins: Record<string, string>): Promise<void>;
}

export class MemoryMcpToolPinStore implements McpToolPinStore {
  private pins: Record<string, string> = {};
  async load(): Promise<Record<string, string>> {
    return { ...this.pins };
  }
  async save(pins: Record<string, string>): Promise<void> {
    this.pins = { ...pins };
  }
}

/** Pins kept in one JSON file (for example ~/.rylow/mcp-tool-pins.json). */
export class FileMcpToolPinStore implements McpToolPinStore {
  constructor(private readonly file: string) {}

  async load(): Promise<Record<string, string>> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.file, "utf8"));
      if (typeof parsed !== "object" || parsed === null) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k] = v;
      return out;
    } catch {
      return {};
    }
  }

  // Saves run one at a time: on Windows, two renames onto the same file at once fail with EPERM.
  private saving: Promise<void> = Promise.resolve();

  save(pins: Record<string, string>): Promise<void> {
    const run = this.saving.then(() => this.write(pins));
    this.saving = run.catch(() => {});
    return run;
  }

  private async write(pins: Record<string, string>): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    // Unique per call: two saves in flight must not write the same temp file.
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmp, `${JSON.stringify(pins, null, 2)}\n`, { mode: 0o600 });
      await fs.rename(tmp, this.file);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }
}
