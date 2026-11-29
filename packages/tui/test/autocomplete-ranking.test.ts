import { getFilteredSuggestions } from "@rylow/tui";
import { describe, expect, it } from "vitest";

describe("Autocomplete Ranking (P05-T11)", () => {
  it("prioritizes exact command match: /mode matches /mode first", () => {
    const suggestions = getFilteredSuggestions("/mode");
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions[0]?.command).toBe("/mode");
  });

  it("prioritizes command prefix over description matches (/re ranks /review, /recall before /effort)", () => {
    const suggestions = getFilteredSuggestions("/re");
    expect(suggestions.length).toBeGreaterThan(0);

    const first3 = suggestions.slice(0, 3).map((s) => s.command);
    expect(first3).toContain("/review");
    expect(first3).toContain("/recall");
    expect(first3).toContain("/resume");

    // /effort matches only via description ("reasoning") so it must come after all prefix matches
    const effortIdx = suggestions.findIndex((s) => s.command === "/effort");
    const reviewIdx = suggestions.findIndex((s) => s.command === "/review");
    const recallIdx = suggestions.findIndex((s) => s.command === "/recall");
    const resumeIdx = suggestions.findIndex((s) => s.command === "/resume");

    expect(reviewIdx).toBeLessThan(effortIdx);
    expect(recallIdx).toBeLessThan(effortIdx);
    expect(resumeIdx).toBeLessThan(effortIdx);
  });

  it("ranks exact match -> prefix -> substring -> description", () => {
    const mockItems = [
      { command: "/some-command", description: "testing foo" },
      { command: "/foo-bar", description: "prefix" },
      { command: "/bar-foo", description: "substring" },
      { command: "/foo", description: "exact" },
    ];

    const results = getFilteredSuggestions("/foo", mockItems);
    expect(results.map((r) => r.command)).toEqual([
      "/foo", // exact (rank 0)
      "/foo-bar", // prefix (rank 1)
      "/bar-foo", // substring (rank 2)
      "/some-command", // description (rank 3)
    ]);
  });
});
