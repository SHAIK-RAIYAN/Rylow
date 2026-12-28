import { defaultRegistry, ModelCatalog } from "@rylow/ai";
import type { ParsedArgs } from "../args.js";
import { applyUserProviderSettings, updateUserSettings } from "../runtime/settings-io.js";
import type { DoctorIO } from "./doctor.js";

/**
 * Handle `rylow model [subcommand]` CLI commands.
 */
export async function runModelCommand(
  args: ParsedArgs,
  io: DoctorIO & { fetchFn?: typeof fetch | undefined },
  catalogInstance?: ModelCatalog,
): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  // Errors never go to stdout: --json output must stay parseable.
  const stderr = io.stderr ?? io.stdout ?? process.stderr;
  const subcommand = args.positionals[0] ?? "list";
  if (!catalogInstance) {
    for (const w of await applyUserProviderSettings(defaultRegistry)) {
      stderr.write(`Warning: ${w}\n`);
    }
  }
  const catalog =
    catalogInstance ?? new ModelCatalog({ registry: defaultRegistry, loadCache: true });

  if (subcommand === "list") {
    const providerFilter =
      typeof args.flags.provider === "string" ? args.flags.provider : undefined;
    const includeUnlisted = Boolean(args.flags.all);
    const models = catalog.listModels({ provider: providerFilter, includeUnlisted });

    if (args.flags.json) {
      stdout.write(`${JSON.stringify(models, null, 2)}\n`);
      return 0;
    }

    stdout.write("Available AI Models:\n\n");
    stdout.write(
      `${"Model Ref".padEnd(32)} ${"Context".padEnd(12)} ${"Input $/M".padEnd(12)} ${"Output $/M".padEnd(12)} ${"Availability"}\n`,
    );
    stdout.write(`${"-".repeat(82)}\n`);

    for (const m of models) {
      const ctxStr = m.contextWindow ? `${Math.round(m.contextWindow / 1000)}k` : "unknown";
      const inPrice =
        m.pricing?.inputPerM !== null && m.pricing?.inputPerM !== undefined
          ? `$${m.pricing.inputPerM.toFixed(2)}`
          : m.freeTier?.available
            ? "free"
            : "unknown";
      const outPrice =
        m.pricing?.outputPerM !== null && m.pricing?.outputPerM !== undefined
          ? `$${m.pricing.outputPerM.toFixed(2)}`
          : m.freeTier?.available
            ? "free"
            : "unknown";

      const refStr = m.ref ?? `${m.provider}/${m.id}`;
      stdout.write(
        `${refStr.padEnd(32)} ${ctxStr.padEnd(12)} ${inPrice.padEnd(12)} ${outPrice.padEnd(12)} ${m.availability}\n`,
      );
    }

    stdout.write("\n");
    return 0;
  }

  if (subcommand === "info") {
    const ref = args.positionals[1];
    if (!ref) {
      stderr.write("Error: Missing model reference.\nUsage: rylow model info <provider/model>\n");
      return 1;
    }

    const model = catalog.getModel(ref);
    if (!model) {
      stderr.write(`Model '${ref}' not found in catalog.\n`);
      return 1;
    }

    if (args.flags.json) {
      stdout.write(`${JSON.stringify(model, null, 2)}\n`);
      return 0;
    }

    stdout.write(`Model: ${model.ref} (${model.displayName ?? model.name ?? model.ref})\n`);
    stdout.write(`${"-".repeat(60)}\n`);
    stdout.write(`Provider:       ${model.provider}\n`);
    stdout.write(`Family:         ${model.family ?? "provider default"}\n`);
    stdout.write(
      `Context Window: ${model.contextWindow ? `${model.contextWindow.toLocaleString("en-US")} tokens` : "unknown (defaults to 32k)"}\n`,
    );
    stdout.write(
      `Max Output:     ${model.maxOutput ? `${model.maxOutput.toLocaleString("en-US")} tokens` : "unspecified"}\n`,
    );
    stdout.write(`Availability:   ${model.availability}\n`);
    stdout.write(`Evidence:       ${model.evidence} (verified at ${model.verifiedAt})\n`);
    stdout.write(`Source:         ${model.source}\n`);

    stdout.write("\nPricing:\n");
    if (model.pricing) {
      stdout.write(`  Currency:     ${model.pricing.currency}\n`);
      stdout.write(
        `  Input:        ${model.pricing.inputPerM !== null ? `$${model.pricing.inputPerM}/M` : "unknown"}\n`,
      );
      stdout.write(
        `  Output:       ${model.pricing.outputPerM !== null ? `$${model.pricing.outputPerM}/M` : "unknown"}\n`,
      );
      if (model.pricing.cachedInputPerM !== undefined && model.pricing.cachedInputPerM !== null) {
        stdout.write(`  Cached Input: $${model.pricing.cachedInputPerM}/M\n`);
      }
      stdout.write(`  As Of:        ${model.pricing.asOf} (${model.pricing.source})\n`);
    } else if (model.freeTier?.available) {
      stdout.write("  Free tier available ($0 / token)\n");
    } else {
      stdout.write("  Pricing unknown\n");
    }

    if (model.freeTier) {
      stdout.write("\nFree Tier:\n");
      stdout.write(`  Available:    ${model.freeTier.available ? "Yes" : "No"}\n`);
      stdout.write(
        `  Data Use:     ${model.freeTier.dataUsedForTraining ? "Used for training (requires user consent)" : "Not used for training"}\n`,
      );
      stdout.write(`  Limits:       ${model.freeTier.limitsNote}\n`);
    }

    stdout.write("\nCapabilities:\n");
    stdout.write(`  Tools:        ${model.caps.tools ? "Supported" : "No"}\n`);
    stdout.write(`  Parallel:     ${model.caps.parallelTools ? "Supported" : "No"}\n`);
    stdout.write(`  Vision:       ${model.caps.vision ? "Supported" : "No"}\n`);
    stdout.write(`  JSON Schema:  ${model.caps.jsonSchema ? "Supported" : "No"}\n`);
    stdout.write(`  Prompt Cache: ${model.caps.promptCache}\n`);

    if (typeof model.caps.reasoning === "object" && model.caps.reasoning !== null) {
      stdout.write(
        `  Reasoning:    Param '${model.caps.reasoning.param}' (Default: ${model.caps.reasoning.default})\n`,
      );
      const levels = Object.entries(model.caps.reasoning.levels)
        .filter(([, v]) => v !== null)
        .map(([k, v]) => `${k}->${v}`)
        .join(", ");
      stdout.write(`  Levels:       ${levels}\n`);
    }

    stdout.write("\n");
    return 0;
  }

  if (subcommand === "set") {
    const ref = args.positionals[1];
    if (!ref) {
      stderr.write("Error: Missing model reference.\nUsage: rylow model set <provider/model>\n");
      return 1;
    }
    // Saving a value the runtime cannot parse would break the next start.
    const slash = ref.indexOf("/");
    if (slash <= 0 || slash === ref.length - 1) {
      stderr.write(
        `Error: '${ref}' is not a model reference. Use <provider>/<model>, for example google/gemini-2.5-flash.\n`,
      );
      return 1;
    }
    if (!defaultRegistry.has(ref.slice(0, slash))) {
      stderr.write(
        `Error: Unknown provider '${ref.slice(0, slash)}'. Run 'rylow provider list' to see the providers.\n`,
      );
      return 1;
    }

    const model = catalog.getModel(ref);
    if (!model) {
      stdout.write(`Warning: Model '${ref}' is unlisted. Pinned to user settings.\n`);
    }

    const saved = await updateUserSettings({ model: { main: ref } });
    if (!saved.ok) {
      stderr.write(`Failed to update settings: ${saved.error}\n`);
      return 1;
    }
    stdout.write(`Default model set to ${ref}\n`);
    return 0;
  }

  if (subcommand === "refresh") {
    const providerId = args.positionals[1];
    stdout.write(
      providerId
        ? `Refreshing model catalog for ${providerId}...\n`
        : "Refreshing model catalog...\n",
    );

    const result = await catalog.refresh(providerId, {
      force: true,
      offline: Boolean(args.flags.offline),
      fetchFn: io.fetchFn,
    });

    for (const pid of result.refreshed) {
      const n = catalog.listModels({ provider: pid }).length;
      stdout.write(`  ✓ ${pid}: ${n} model(s)\n`);
    }
    // A local server (Ollama, LM Studio, ...) that is not running is normal, not a failure.
    const notRunning = result.failed.filter(
      (f) =>
        defaultRegistry.get(f.provider)?.authType === "none" &&
        /fetch failed|ECONNREFUSED|connect/i.test(f.error),
    );
    const failed = result.failed.filter((f) => !notRunning.includes(f));
    for (const f of failed) {
      stdout.write(`  ✗ ${f.provider}: ${f.error}\n`);
    }
    if (notRunning.length > 0) {
      stdout.write(`  - not running: ${notRunning.map((f) => f.provider).join(", ")}\n`);
    }
    if (result.skipped.length > 0) {
      stdout.write(
        `  - skipped (no credential configured): ${result.skipped.join(", ")}. Run 'rylow auth login <provider>'.\n`,
      );
    }
    stdout.write(
      `Catalog refreshed: ${result.count} model(s) available. Cache: ${catalog.getCachePath()}\n`,
    );
    return failed.length > 0 && result.refreshed.length === 0 ? 1 : 0;
  }

  stderr.write(
    `Unknown model subcommand: ${subcommand}\nUsage: rylow model [list|info|set|refresh] [model-ref]\n`,
  );
  return 1;
}
