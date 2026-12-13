import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ closes: 0, beforeOpen: undefined as undefined | (() => void) }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (p: string, f: string) => {
      state.beforeOpen?.();
      const handle = await real.open(p, f);
      return new Proxy(handle, {
        get(target, key) {
          if (key === "close") {
            return () => {
              state.closes++;
              return target.close();
            };
          }
          const v = Reflect.get(target, key) as unknown;
          return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
      });
    },
  };
});

import { isSecretPath, openInJail } from "../src/path-jail.js";

describe("openInJail swap detection (P08 carry-over)", () => {
  let base: string;
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-jail-swap-"));
    state.closes = 0;
    state.beforeOpen = undefined;
  });
  afterEach(() => {
    state.beforeOpen = undefined;
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("closes the handle exactly once when the swap check fails", async () => {
    const ws = path.join(base, "ws");
    const outside = path.join(base, "outside");
    fs.mkdirSync(path.join(ws, "sub"), { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(ws, "sub", "f.txt"), "in");
    fs.writeFileSync(path.join(outside, "f.txt"), "out");
    // Swap ws/sub for a junction to the outside dir after the jail check, before the open.
    state.beforeOpen = () => {
      fs.renameSync(path.join(ws, "sub"), path.join(ws, "sub-real"));
      fs.symlinkSync(
        outside,
        path.join(ws, "sub"),
        process.platform === "win32" ? "junction" : "dir",
      );
    };
    await expect(
      openInJail(path.join(ws, "sub", "f.txt"), "r", { workspaceRoot: ws }),
    ).rejects.toThrow(/TOCTOU/);
    expect(state.closes).toBe(1);
  });
});

describe("isSecretPath home boundary (P08 carry-over)", () => {
  it("flags ~/.ssh and ~/.aws but not look-alikes or paths outside home", () => {
    const home = os.homedir();
    expect(isSecretPath(path.join(home, ".ssh", "config"))).toBe(true);
    expect(isSecretPath(path.join(home, ".aws", "config"))).toBe(true);
    expect(isSecretPath(path.join(home, "..foo", ".ssh", "config"))).toBe(false);
    expect(isSecretPath(path.join(path.dirname(home), "other", ".ssh", "config"))).toBe(false);
    expect(isSecretPath(path.join(home, "projects", "ssh", "config"))).toBe(false);
  });
});
