import { PROVIDER_ENV_VARS } from "@rylow/ai";
import { PROVIDER_API_KEY_ENV_VARS } from "@rylow/sandbox";
import { describe, expect, it } from "vitest";

/**
 * @rylow/sandbox cannot import @rylow/ai (layering), so it keeps its own copy of the
 * model-provider API key variables it strips from child processes. This test lives in the
 * CLI, which may import both, and fails when the two lists drift.
 */
describe("provider API key env var lists stay in sync (P08 carry-over)", () => {
  // Integration tokens (not model-provider keys): handled by the secret-name patterns and
  // allowed through envPassthrough on purpose (for example `gh` needs GITHUB_TOKEN).
  const INTEGRATION_PROVIDERS = new Set(["github", "vercel"]);

  const aiVars = Object.entries(PROVIDER_ENV_VARS)
    .filter(([provider]) => !INTEGRATION_PROVIDERS.has(provider))
    .flatMap(([, vars]) => vars);

  it("every model-provider variable in @rylow/ai is stripped by the sandbox", () => {
    const missing = aiVars.filter((v) => !PROVIDER_API_KEY_ENV_VARS.has(v));
    expect(missing).toEqual([]);
  });

  it("the sandbox list has nothing @rylow/ai does not know about", () => {
    const extra = [...PROVIDER_API_KEY_ENV_VARS].filter((v) => !aiVars.includes(v));
    expect(extra).toEqual([]);
  });

  it("integration providers are exactly the ones excluded here", () => {
    const providers = Object.keys(PROVIDER_ENV_VARS);
    for (const p of INTEGRATION_PROVIDERS) expect(providers).toContain(p);
  });
});
