import { describe, expect, it } from "vitest";

describe("Network guard test", () => {
  it("blocks outbound non-loopback network calls with NETWORK_IN_TEST error", async () => {
    await expect(fetch("https://example.com")).rejects.toThrow("NETWORK_IN_TEST");
  });
});
