import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import * as release from "../../../scripts/release.mjs";

const { bumpOf, highestBump, nextVersion, pickTags, releaseNotes } = release as {
  bumpOf: (m: string) => string;
  highestBump: (m: string[]) => string;
  nextVersion: (base: string, bump: string) => string | null;
  pickTags: (t: string[]) => { latestAny: string | null; latestStable: string | null };
  releaseNotes: (m: string[]) => string;
};

describe("release version from Conventional Commits", () => {
  it("maps commit types to bumps", () => {
    expect(bumpOf("feat(tui): new theme")).toBe("minor");
    expect(bumpOf("fix: crash on resize")).toBe("patch");
    expect(bumpOf("perf(cli): faster start")).toBe("patch");
    expect(bumpOf("feat!: drop node 20")).toBe("major");
    expect(bumpOf("refactor: x\n\nBREAKING CHANGE: settings moved")).toBe("major");
    expect(bumpOf("docs: readme")).toBe("none");
    expect(bumpOf("chore(deps): bump")).toBe("none");
    expect(bumpOf("Merge pull request #12 from a/b")).toBe("none");
  });

  it("takes the highest bump and computes the next version", () => {
    expect(highestBump(["docs: a", "fix: b", "feat: c"])).toBe("minor");
    expect(highestBump(["docs: a", "chore: b"])).toBe("none");
    expect(nextVersion("0.1.0", "patch")).toBe("0.1.1");
    expect(nextVersion("0.1.3", "minor")).toBe("0.2.0");
    // While 0.x, a breaking change is a minor bump.
    expect(nextVersion("0.4.2", "major")).toBe("0.5.0");
    expect(nextVersion("1.4.2", "major")).toBe("2.0.0");
    expect(nextVersion("0.0.0", "minor")).toBe("0.1.0");
    expect(nextVersion("1.0.0", "none")).toBeNull();
  });

  it("finds the newest stable and newest tag, prereleases sorting before their release", () => {
    expect(pickTags(["v0.1.0-alpha.2", "v0.1.0-alpha.10", "v0.1.0-alpha.4"])).toEqual({
      latestAny: "v0.1.0-alpha.10",
      latestStable: null,
    });
    expect(pickTags(["v0.1.0-alpha.4", "v0.1.0", "v0.2.0-beta.1", "junk"])).toEqual({
      latestAny: "v0.2.0-beta.1",
      latestStable: "v0.1.0",
    });
    expect(pickTags([])).toEqual({ latestAny: null, latestStable: null });
  });

  it("groups release notes and skips non-release commits", () => {
    const notes = releaseNotes([
      "feat(tui): themes",
      "fix: paste",
      "docs: readme",
      "feat!: new config",
    ]);
    expect(notes).toContain("### Breaking\n\n- new config");
    expect(notes).toContain("### Features\n\n- **tui:** themes");
    expect(notes).toContain("### Fixes\n\n- paste");
    expect(notes).not.toContain("readme");
  });
});
