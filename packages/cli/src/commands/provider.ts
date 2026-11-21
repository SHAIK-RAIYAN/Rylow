import { defaultRegistry } from "@rylow/ai";
import type { ParsedArgs } from "../args.js";
import type { DoctorIO } from "./doctor.js";

/**
 * Handle `rylow provider [subcommand]` CLI commands.
 */
export function runProviderCommand(args: ParsedArgs, io: DoctorIO): number {
  const stdout = io.stdout ?? process.stdout;
  const subcommand = args.positionals[0] ?? "list";

  if (subcommand !== "list") {
    stdout.write(`Unknown provider subcommand: ${subcommand}\nUsage: rylow provider list\n`);
    return 1;
  }

  const providers = defaultRegistry.list();

  if (args.flags.json) {
    const jsonOutput = providers.map((p) => {
      const apiKey = defaultRegistry.resolveApiKey(p.id);
      return {
        id: p.id,
        name: p.name,
        family: p.family,
        baseUrl: p.baseUrl,
        authType: p.authType,
        configured: p.authType === "none" || Boolean(apiKey),
        defaultModel: p.defaultModel ?? null,
      };
    });
    stdout.write(`${JSON.stringify(jsonOutput, null, 2)}\n`);
    return 0;
  }

  stdout.write("Configured AI Providers:\n\n");
  stdout.write(
    `${"ID".padEnd(14)} ${"Name".padEnd(20)} ${"Family".padEnd(16)} ${"Base URL".padEnd(32)} ${"Status"}\n`,
  );
  stdout.write(`${"-".repeat(95)}\n`);

  for (const p of providers) {
    const apiKey = defaultRegistry.resolveApiKey(p.id);
    const configured = p.authType === "none" || Boolean(apiKey);
    const statusStr = configured ? "Ready" : "Missing Key";

    stdout.write(
      `${p.id.padEnd(14)} ${p.name.padEnd(20)} ${p.family.padEnd(16)} ${p.baseUrl.padEnd(32)} ${statusStr}\n`,
    );
  }

  stdout.write("\n");
  return 0;
}
