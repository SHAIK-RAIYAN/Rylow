import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { createSpawnClientFn } from "../src/lsp/spawn.js";

const config = {
  command: ["typescript-language-server", "--stdio"],
  extensions: [".ts"],
  rootMarkers: [],
};

function fakeChild(kind: "enoent" | "ok") {
  const child = Object.assign(new EventEmitter(), {
    pid: kind === "ok" ? 4242 : undefined,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killed: false,
    exitCode: null as number | null,
    kill() {
      this.killed = true;
      return true;
    },
  });
  if (kind === "enoent") {
    setImmediate(() =>
      child.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" })),
    );
  } else {
    setImmediate(() => child.emit("spawn"));
  }
  return child;
}

describe("createSpawnClientFn (P09-T04)", () => {
  it("returns null and reports not-installed on ENOENT", async () => {
    const missing: string[] = [];
    const spawn = createSpawnClientFn({
      spawn: (() => fakeChild("enoent")) as never,
      onNotInstalled: (name, cmd) => missing.push(`${name}:${cmd}`),
    });
    expect(await spawn("typescript", config, process.cwd())).toBeNull();
    expect(missing).toEqual(["typescript:typescript-language-server"]);
  });

  it("spawns with piped stdio and windowsHide, and kills the child on shutdown", async () => {
    let seen: { cmd: string; args: readonly string[]; opts: Record<string, unknown> } | undefined;
    const child = fakeChild("ok");
    const spawn = createSpawnClientFn({
      spawn: ((cmd: string, args: readonly string[], opts: Record<string, unknown>) => {
        seen = { cmd, args, opts };
        return child;
      }) as never,
    });
    const client = await spawn("typescript", config, process.cwd());
    expect(client).not.toBeNull();
    expect(seen?.cmd).toBe("typescript-language-server");
    expect(seen?.args).toEqual(["--stdio"]);
    expect(seen?.opts.stdio).toBe("pipe");
    expect(seen?.opts.windowsHide).toBe(true);
    await client?.shutdown();
    expect(child.killed).toBe(true);
  });
});
