import {
  closestId,
  defaultCredentialManager,
  defaultRegistry,
  type LocalServer,
  listOpenRouterFreeModels,
  ModelCatalog,
  type ProviderAuthStatus,
  type ProviderDef,
  type ProviderRegistry,
  providerEnvVar,
  providerOffersFreeTier,
} from "@rylow/ai";
import type { SelectorItem } from "@rylow/tui";
import { readUserSettings } from "../../runtime/settings-io.js";
import { connectProvider, shortName, showDataPolicyNote, withProgress } from "../connect-core.js";
import { localStartHint } from "../errors.js";
import { hostedProviders } from "../model-picker.js";
import type { CommandContext, SlashCommandResult } from "./shared.js";

/** What /connect needs from /model (injected: the two files import each other otherwise). */
export interface ConnectDeps {
  pickModel: (ctx: CommandContext, onlyProvider?: string) => Promise<SlashCommandResult>;
  /** Fresh local servers (re-probes; capped so the list opens at once). */
  localServers: (ctx: CommandContext) => Promise<readonly LocalServer[]>;
}

/** One-word status shown next to a provider in the /connect list. */
export function connectStatus(
  def: ProviderDef,
  status: ProviderAuthStatus | undefined,
  detected: boolean,
): string | undefined {
  if (def.authType === "none") return detected ? "detected" : undefined;
  if (!status?.hasCredential) return undefined;
  return status.source === "env" ? "key in env" : "connected";
}

/**
 * Searchable /connect list: free options first (OpenRouter, Gemini, Groq), then detected local
 * servers, then every other provider. The badge says connected, key in env or detected; a
 * provider with none of those is simply not set.
 */
export function buildConnectItems(input: {
  registry: ProviderRegistry;
  catalog: ModelCatalog;
  statuses: ReadonlyMap<string, ProviderAuthStatus>;
  local: readonly LocalServer[];
}): SelectorItem<string>[] {
  const { registry, catalog, statuses } = input;
  const detected = new Map(input.local.map((s) => [s.providerId, s] as const));
  const item = (def: ProviderDef, group: string): SelectorItem<string> => {
    const badge = connectStatus(def, statuses.get(def.id), detected.has(def.id));
    const server = detected.get(def.id);
    const free = providerOffersFreeTier(def, catalog) || def.id === "openrouter";
    return {
      id: def.id,
      label: shortName(def),
      ...(badge ? { badge } : {}),
      ...(server
        ? { description: `${server.models.filter((m) => !m.embedding).length} models` }
        : free
          ? { description: def.id === "openrouter" ? "free models, one key" : "free tier" }
          : {}),
      group,
      keywords: `${def.id} ${def.name}${free ? " free" : ""}`,
    };
  };

  const hosted = hostedProviders(registry);
  const isFree = (d: ProviderDef) => providerOffersFreeTier(d, catalog) || d.id === "openrouter";
  const freeFirst = ["openrouter", "google", "groq"];
  const free = hosted
    .filter(isFree)
    .sort((a, b) => freeFirst.indexOf(a.id) - freeFirst.indexOf(b.id));
  const locals = input.local
    .map((s) => registry.get(s.providerId))
    .filter((d): d is ProviderDef => Boolean(d));
  const rest = hosted.filter((d) => !isFree(d));
  return [
    ...free.map((d) => item(d, "Free")),
    ...locals.map((d) => item(d, "On this machine")),
    ...rest.map((d) => item(d, "Providers")),
  ];
}

/** Provider ids named by people for the same provider. */
const ALIAS: Record<string, string> = {
  gemini: "google",
  "google-gemini": "google",
  lmstudio: "lmstudio",
};

/**
 * /connect (alias /login): pick a provider, use the key from the environment with one Enter or
 * paste one (masked), test it, store it, then land in /model for that provider.
 * `/connect <provider> [key] [--no-verify]` skips the list; `/connect remove <provider>` forgets a key.
 */
export async function handleConnect(
  ctx: CommandContext,
  deps: ConnectDeps,
): Promise<SlashCommandResult> {
  const { state, args } = ctx;
  const registry = defaultRegistry;

  if (args[0]?.toLowerCase() === "remove") {
    return ctx.rerun(`/logout ${args.slice(1).join(" ")}`.trim());
  }

  const noVerify = args.includes("--no-verify");
  const positional = args.filter((a) => !a.startsWith("--"));
  let provId = positional[0]?.toLowerCase();
  if (provId) provId = ALIAS[provId] ?? provId;
  const directKey = positional[1];
  const catalog = new ModelCatalog({ registry, loadCache: true });
  const hosted = hostedProviders(registry);

  if (!provId) {
    const local = await deps.localServers(ctx);
    let statuses = new Map<string, ProviderAuthStatus>();
    try {
      const list = await defaultCredentialManager.getStatus(hosted.map((p) => p.id));
      statuses = new Map(list.map((s) => [s.providerId, s] as const));
    } catch {
      // Without status the list still works; every provider just shows as not set.
    }
    const items = buildConnectItems({ registry, catalog, statuses, local });
    if (!state.openSelector) {
      const rows = items.map((i) => `  ${i.id.padEnd(11)} ${i.badge ?? "not set"}`);
      return {
        handled: true,
        message: ["Providers (connect one with /connect <provider> [key]):", ...rows].join("\n"),
      };
    }
    const picked = await state.openSelector("Connect a provider", items, {
      fuzzy: true,
      maxVisible: 10,
      footer: "   ↑ ↓ Move   Enter Connect   Esc Cancel   Type to search",
    });
    if (!picked?.id) return { handled: true };
    provId = picked.id;
  }

  const def = registry.get(provId);
  if (!def) {
    const near = closestId(
      provId,
      hosted.map((p) => p.id),
    );
    return {
      handled: true,
      message: `Unknown provider '${provId}'.${near ? ` Did you mean ${near}?` : ""}\nProviders: ${hosted.map((p) => p.id).join(", ")}`,
    };
  }

  if (def.authType === "none") {
    const local = await deps.localServers(ctx);
    const server = local.find((s) => s.providerId === def.id);
    if (!server) {
      return {
        handled: true,
        message: `${shortName(def)} is not running. ${localStartHint(def.id) ?? "Start the server first"}, then /connect again.`,
      };
    }
    if (!state.openSelector) {
      return { handled: true, message: `${def.name} needs no key. Pick a model with /model.` };
    }
    return deps.pickModel(ctx, def.id);
  }

  const name = shortName(def);
  const outcome = await connectProvider({
    state,
    def,
    credentialManager: defaultCredentialManager,
    directKey,
    noVerify,
  });
  if (outcome.status === "cancelled")
    return { handled: true, message: "Cancelled. Nothing was saved." };
  if (outcome.status === "failed") return { handled: true, message: outcome.message };

  let line: string;
  if (outcome.source === "env") {
    line = `✓ ${name} connected. Using ${outcome.envVar ?? providerEnvVar(def.id)} from your environment.`;
  } else if (outcome.fingerprint && (outcome.source === "keychain" || outcome.source === "file")) {
    line = `✓ ${name} connected. Key saved in ${outcome.source} (${outcome.fingerprint}).`;
  } else {
    line = `✓ ${name} connected.`;
  }

  // OpenRouter: list the free models now so the picker has them, and say how many.
  if (def.id === "openrouter") {
    const key = (await defaultCredentialManager.resolve(def.id))?.value;
    const free = await withProgress(state, "Loading free models...", () =>
      listOpenRouterFreeModels({ apiKey: key, fetchFn: state.fetchFn, force: true }),
    );
    if (free.models.length > 0) line += ` ${free.models.length} free models.`;
  }
  state.committedLines.push([{ text: line, style: "status.segment.mode" }]);

  const settings = await readUserSettings().catch(() => ({}) as Record<string, unknown>);
  const ack = (settings.privacy as { acknowledged?: Record<string, unknown> } | undefined)
    ?.acknowledged;
  await showDataPolicyNote(state, def, ack);

  if (!state.openSelector) {
    return { handled: true, message: `${line}\nPick a model with /model.` };
  }
  return deps.pickModel(ctx, def.id);
}
