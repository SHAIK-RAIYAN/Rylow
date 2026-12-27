import {
  closestId,
  defaultCredentialManager,
  defaultRegistry,
  getModelEffortInfo,
  ModelCatalog,
  PROVIDER_ENV_VARS,
  type ProviderDef,
  validateEffortLevel,
  verifyApiKey,
} from "@rylow/ai";
import { type ApprovalMode, generateEventId } from "@rylow/protocol";
import type { SelectorItem } from "@rylow/tui";
import {
  settingsWriteNote,
  updateUserSettings,
  userSettingsPath,
} from "../../runtime/settings-io.js";
import {
  effortPickerItems,
  hostedProviders,
  modelListLines,
  modelPickerItems,
  providerPickerItems,
} from "../model-picker.js";
import { validateKeyFormat } from "../onboarding.js";
import type { CommandContext, SlashCommandResult } from "./shared.js";
import {
  applyModelChange,
  formatCount,
  formatUsd,
  MODE_DESCRIPTIONS,
  REFRESH_MODELS_ID,
  readyProviders,
  selectableModes,
  VALID_MODES,
  YOLO_DISABLED_MESSAGE,
} from "./shared.js";

/** Switch the active model: session state, settings file and the event log. */
async function switchModel(ctx: CommandContext, ref: string): Promise<SlashCommandResult> {
  const { state } = ctx;
  const catalog = new ModelCatalog({ registry: defaultRegistry, loadCache: true });
  const slash = ref.indexOf("/");
  const providerId = slash > 0 ? ref.slice(0, slash) : undefined;
  if (!providerId || !defaultRegistry.get(providerId)) {
    const lower = ref.toLowerCase();
    const matches = catalog
      .listModels()
      .map((m) => m.ref ?? "")
      .filter(Boolean)
      .filter((r) => r.toLowerCase().includes(lower.split("/").pop() ?? lower))
      .slice(0, 5);
    const near = providerId
      ? closestId(
          providerId,
          defaultRegistry.list().map((p) => p.id),
        )
      : undefined;
    const hints = [
      ...(near ? [`provider '${near}'?`] : []),
      ...(matches.length > 0 ? [`Did you mean: ${matches.join(", ")}`] : []),
    ];
    return {
      handled: true,
      message: [
        `Unknown model '${ref}'. Use <provider>/<model-id>.`,
        ...hints,
        "Run /model to pick from the catalog.",
      ].join("\n"),
    };
  }
  const previousModel = state.model;
  // Name, free badge, unknown-cost flag and context % all follow the new model.
  applyModelChange(state, ref);
  const saved = await updateUserSettings({ model: { main: ref } });
  if (state.session) {
    await state.session.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: state.session.sessionId,
      agent: "main",
      type: "model.switched",
      data: { previousModel, newModel: ref },
    });
  }
  const uncatalogued = catalog.getModel(ref)
    ? ""
    : "\nNote: this id is not in the model catalog; the provider may reject it.";
  return {
    handled: true,
    message: `✓ Active model switched to: ${ref}${settingsWriteNote(saved)}${uncatalogued}`,
  };
}

/** The /model selector, optionally limited to one provider. */
async function pickModel(ctx: CommandContext, onlyProvider?: string): Promise<SlashCommandResult> {
  const { state } = ctx;
  const catalog = new ModelCatalog({ registry: defaultRegistry, loadCache: true });
  if (state.openSelector) {
    const ready = await readyProviders();
    const modelItems = modelPickerItems(catalog, defaultRegistry, {
      current: state.model,
      hasKey: (id) => ready.has(id),
      provider: onlyProvider,
    });
    modelItems.push({
      id: REFRESH_MODELS_ID,
      label: "Refresh models…",
      description: "Ask each configured provider which models it serves (rylow model refresh)",
    });

    const picked = await state.openSelector("Select Model", modelItems);
    if (picked?.id === REFRESH_MODELS_ID) {
      const res = await catalog.refresh(undefined, { force: true });
      const parts = [`Refreshed: ${res.refreshed.join(", ") || "none"}`];
      for (const f of res.failed) parts.push(`${f.provider} failed: ${f.error}`);
      state.committedLines.push([{ text: parts.join(" · "), style: "text.subtle" }]);
      // Reopen the picker with the refreshed catalog (cache was just written).
      return pickModel(ctx, onlyProvider);
    }
    if (picked?.id) return switchModel(ctx, picked.id);
    return { handled: true };
  }

  // Non-interactive / plain mode fallback
  const example = catalog.defaultFor("google") ?? "provider/model-id";
  const lines = [
    `Current model: ${state.model || "(none; run /setup)"}`,
    "",
    "Available Models:",
    ...modelListLines(catalog, defaultRegistry),
    "",
    `Usage: /model <provider/model-id> (e.g. /model ${example})`,
  ];
  return { handled: true, message: lines.join("\n") };
}

/** The /platform selector: providers with credential status; routes to /login or /model. */
async function pickProvider(ctx: CommandContext): Promise<SlashCommandResult> {
  const { state } = ctx;
  const providers = defaultRegistry.list().filter((p) => p.id !== "gemini");
  if (!state.openSelector) {
    const ready = await readyProviders();
    const list = providers
      .map(
        (p: ProviderDef) =>
          `  - ${p.id} (${p.family}, ${p.baseUrl}) ${p.authType === "none" ? "local" : ready.has(p.id) ? "key found" : "no key"}`,
      )
      .join("\n");
    return {
      handled: true,
      message: `Configured providers:
${list || "  (none)"}`,
    };
  }
  const ready = await readyProviders();
  const picked = await state.openSelector(
    "Select Provider",
    providers.map((p) => ({
      id: p.id,
      label: p.name,
      group: p.authType === "none" ? "Local (no key)" : "Cloud",
      badge: p.authType === "none" ? "local" : ready.has(p.id) ? "● ready" : "no key",
      description: p.baseUrl,
    })),
  );
  if (!picked?.id) return { handled: true };
  const def = defaultRegistry.get(picked.id);
  if (def && def.authType !== "none" && !ready.has(def.id)) return ctx.rerun(`/login ${def.id}`);
  return pickModel(ctx, picked.id);
}

/** Other spellings of a theme; "safe" is the high-contrast, color-blind-safe theme. */
const THEME_ALIASES: Record<string, string> = {
  safe: "high-contrast",
  contrast: "high-contrast",
  tokyonight: "tokyo-night",
  "rylow-dark": "dark",
  "rylow-light": "light",
};

const COLOR_TOKENS = [
  "accent",
  "text",
  "subtle",
  "border",
  "background",
  "success",
  "warning",
  "error",
];

/** /settings: a selector of setting groups; each opens its own selector or input. */
async function handleSettings(ctx: CommandContext): Promise<SlashCommandResult> {
  const { state, args } = ctx;
  const sub = args[0]?.toLowerCase();
  const val = args[1];
  const file = userSettingsPath();

  // The same checks as /model and /effort: a typo is refused, not saved.
  if (sub === "model" && val) return ctx.rerun(`/model ${val}`);
  if (sub === "effort" && val) return ctx.rerun(`/effort ${val}`);

  const summary = [
    `Rylow User Settings (${file}):`,
    `  Active Model:     ${state.model || "(none; run /setup)"}`,
    `  Reasoning Effort: ${state.status.effort ?? "model default"}`,
    `  Approval Mode:    ${state.mode}`,
    `  Active Theme:     ${state.theme ?? "dark"}`,
    `  Workspace:        ${state.workspaceRoot}`,
  ];
  if (!state.openSelector) {
    return {
      handled: true,
      message: [...summary, "", "Usage: /settings [model <id> | effort <level>]"].join("\n"),
    };
  }

  const pick = state.openSelector;
  const groups: SelectorItem<string>[] = [
    { id: "model", label: "Model", description: state.model || "not set" },
    { id: "effort", label: "Effort", description: state.status.effort ?? "model default" },
    { id: "mode", label: "Mode", description: state.mode },
    { id: "theme", label: "Theme", description: state.theme ?? "dark" },
    {
      id: "colors",
      label: "Colors",
      description: "Override accent, text, border... on top of the theme",
    },
    { id: "context", label: "Context", description: "Auto-compaction threshold, repository map" },
    { id: "checks", label: "Checks", description: "Verify after edit, fix attempts" },
    { id: "mcp", label: "MCP", description: "Servers and their status" },
    { id: "agents", label: "Agents", description: "Subagent monitor" },
  ];
  const group = await pick(`Settings (${file})`, groups);
  if (!group?.id) return { handled: true };

  switch (group.id) {
    case "model":
    case "effort":
    case "mode":
    case "theme":
    case "mcp":
    case "agents":
      return ctx.rerun(`/${group.id}`);
    case "colors": {
      const token = await pick(
        "Color to override",
        COLOR_TOKENS.map((t) => ({
          id: t,
          label: t,
          description: "Hex like #ff8800, or empty to reset",
        })),
      );
      if (!token?.id) return { handled: true };
      if (!state.openTextInput) return { handled: true, message: "Colors need the text input." };
      const hex = await state.openTextInput(`Color for ${token.id} (#RRGGBB, empty resets)`, {
        placeholder: "#ff8800",
      });
      if (hex === null) return { handled: true };
      const value = hex.trim() === "" ? null : hex.trim();
      if (value !== null && !/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value)) {
        return { handled: true, message: `'${value}' is not a color. Use #RGB or #RRGGBB.` };
      }
      const saved = await updateUserSettings({ ui: { colors: { [token.id]: value } } });
      return {
        handled: true,
        message: `✓ ui.colors.${token.id} ${value ? `set to ${value}` : "reset"}; applies on the next launch${settingsWriteNote(saved)}`,
      };
    }
    case "context": {
      const opt = await pick("Context", [
        { id: "0.6", label: "Compact at 60%", description: "Early, keeps more headroom" },
        { id: "0.7", label: "Compact at 70%" },
        { id: "0.8", label: "Compact at 80%", description: "Default" },
        { id: "0.9", label: "Compact at 90%", description: "Late, fewer summaries" },
        { id: "repo-on", label: "Repository map in prompt: on" },
        { id: "repo-off", label: "Repository map in prompt: off" },
      ]);
      if (!opt?.id) return { handled: true };
      const patch =
        opt.id === "repo-on"
          ? { context: { repoMapInPrompt: true } }
          : opt.id === "repo-off"
            ? { context: { repoMapInPrompt: false } }
            : { context: { compactAt: Number(opt.id) } };
      const saved = await updateUserSettings(patch);
      return { handled: true, message: `✓ ${opt.label}${settingsWriteNote(saved)}` };
    }
    case "checks": {
      const opt = await pick("Checks", [
        { id: "on", label: "Verify after edit: on" },
        { id: "off", label: "Verify after edit: off" },
        ...[0, 1, 3, 5].map((n) => ({ id: `fix-${n}`, label: `Fix attempts: ${n}` })),
      ]);
      if (!opt?.id) return { handled: true };
      const patch = opt.id.startsWith("fix-")
        ? { checks: { maxFixAttempts: Number(opt.id.slice(4)) } }
        : { checks: { verifyAfterEdit: opt.id === "on" } };
      const saved = await updateUserSettings(patch);
      return { handled: true, message: `✓ ${opt.label}${settingsWriteNote(saved)}` };
    }
    default:
      return { handled: true };
  }
}

/** Slash commands of the "model" group. Returns undefined when the command is not in this group. */
export async function handleModelCommand(
  ctx: CommandContext,
): Promise<SlashCommandResult | undefined> {
  const { command, args, state } = ctx;
  switch (command) {
    case "/model": {
      const modelArg = args[0];
      if (modelArg) return switchModel(ctx, modelArg);
      return pickModel(ctx);
    }

    case "/theme": {
      const themeArg = args[0]?.toLowerCase();
      const themes = [
        "dark",
        "light",
        "tokyo-night",
        "nord",
        "solarized-dark",
        "solarized-light",
        "high-contrast",
        "mono",
        "auto",
        "safe",
        ...(state.customThemeNames ?? []),
      ];

      if (!themeArg) {
        if (state.openSelector) {
          const currentRaw = state.theme ?? "dark";
          const current = THEME_ALIASES[currentRaw] ?? currentRaw;
          const here = (id: string): string | undefined =>
            current === id ? "★ current" : undefined;
          const themeItems: SelectorItem<string>[] = [
            {
              id: "auto",
              label: "auto",
              badge: here("auto"),
              description: "Light or dark, following your terminal",
            },
            { id: "dark", label: "dark", badge: here("dark"), description: "Dark background" },
            {
              id: "light",
              label: "light",
              badge: here("light"),
              description: "Light background",
            },
            {
              id: "safe",
              label: "safe",
              badge: here("high-contrast"),
              description: "High contrast, safe for color blindness",
            },
            {
              id: "tokyo-night",
              label: "tokyo-night",
              badge: here("tokyo-night"),
              description: "Dark, cyan and purple",
            },
            { id: "nord", label: "nord", badge: here("nord"), description: "Dark, cool blue" },
            {
              id: "solarized-dark",
              label: "solarized-dark",
              badge: here("solarized-dark"),
              description: "Dark, soft contrast",
            },
            {
              id: "solarized-light",
              label: "solarized-light",
              badge: here("solarized-light"),
              description: "Light, warm",
            },
            { id: "mono", label: "mono", badge: here("mono"), description: "No colors" },
          ];
          for (const custom of state.customThemeNames ?? []) {
            themeItems.push({
              id: custom,
              label: custom,
              badge: here(custom),
              description: "Your own theme",
            });
          }
          // The theme changes live as the person moves through the list; Esc restores it.
          const before = state.theme ?? "dark";
          const picked = await state.openSelector("Select Terminal Theme", themeItems, {
            onHighlight: (item) => {
              state.setTheme?.(THEME_ALIASES[item.id] ?? item.id);
            },
          });
          if (!picked?.id) state.setTheme?.(before);
          if (picked?.id) {
            const name = THEME_ALIASES[picked.id] ?? picked.id;
            state.setTheme?.(name);
            const saved = await updateUserSettings({ ui: { theme: name } });
            return {
              handled: true,
              message: `✓ Active theme switched to: ${picked.id}${settingsWriteNote(saved)}`,
            };
          }
          return { handled: true };
        }

        return {
          handled: true,
          message: [
            "Themes:",
            `  Available: ${themes.join(", ")}`,
            "Usage: /theme <name>  (auto follows your terminal; safe is high contrast)",
          ].join("\n"),
        };
      }

      const name = THEME_ALIASES[themeArg] ?? themeArg;
      if (
        !themes.some((t) => t.toLowerCase() === name) &&
        !Object.values(THEME_ALIASES).includes(name)
      ) {
        return {
          handled: true,
          message: `Unknown theme '${themeArg}'. Available: ${themes.join(", ")}`,
        };
      }

      const switched = state.setTheme?.(name);
      if (!state.setTheme) state.theme = name;
      const saved = await updateUserSettings({ ui: { theme: name } });
      return {
        handled: true,
        message: `${switched ? `✓ Active theme switched to: ${themeArg}` : `Theme preference set to: ${themeArg}`}${settingsWriteNote(saved)}`,
      };
    }

    case "/cost": {
      // Totals per model from the chat's usage records; at most a handful of lines.
      const byModel = new Map<
        string,
        { tokens: number; cost: number; unknown: boolean; free: boolean }
      >();
      let requests = 0;
      let cacheRead = 0;
      let freshInput = 0;
      for (const ev of state.session?.getEvents() ?? []) {
        if (ev.type !== "usage.recorded" || !ev.data) continue;
        const d = ev.data as Record<string, unknown>;
        const ref = typeof d.model === "string" && d.model ? d.model : state.model || "unknown";
        const entry = byModel.get(ref) ?? { tokens: 0, cost: 0, unknown: false, free: true };
        const input = Number(d.inputTokens ?? 0);
        const cached = Number(d.cachedInputTokens ?? 0);
        entry.tokens +=
          input + Number(d.outputTokens ?? 0) + cached + Number(d.cacheWriteTokens ?? 0);
        if (typeof d.costUsd === "number") {
          entry.cost += d.costUsd;
          if (d.costUsd > 0) entry.free = false;
        } else {
          entry.unknown = true;
          entry.free = false;
        }
        byModel.set(ref, entry);
        requests++;
        cacheRead += cached;
        freshInput += input;
      }
      if (requests === 0) {
        return { handled: true, message: "Nothing spent yet in this chat." };
      }
      const costOf = (e: { cost: number; unknown: boolean }): string =>
        e.unknown ? (e.cost > 0 ? `${formatUsd(e.cost)}+` : "price unknown") : formatUsd(e.cost);
      const all = [...byModel.entries()];
      const totalCost = all.reduce((n, [, e]) => n + e.cost, 0);
      const totalTokens = all.reduce((n, [, e]) => n + e.tokens, 0);
      const anyUnknown = all.some(([, e]) => e.unknown);
      const lines = [
        `This chat: ${anyUnknown ? `${formatUsd(totalCost)}+ (some prices unknown)` : formatUsd(totalCost)} · ${formatCount(totalTokens)} tokens · ${requests} request${requests === 1 ? "" : "s"}`,
      ];
      if (all.length > 1) {
        for (const [ref, e] of all.slice(0, 5)) {
          lines.push(`  ${ref}: ${costOf(e)} · ${formatCount(e.tokens)} tokens`);
        }
        if (all.length > 5) lines.push(`  …and ${all.length - 5} more models`);
      }
      if (cacheRead > 0 && cacheRead + freshInput > 0) {
        const saved = Math.round((cacheRead / (cacheRead + freshInput)) * 100);
        lines.push(`${saved}% of what was sent had been seen before, which costs less.`);
      }
      return { handled: true, message: lines.join("\n") };
    }

    case "/effort": {
      const catalog = new ModelCatalog({ registry: defaultRegistry, loadCache: true });
      const currentModel = catalog.getModel(state.model);
      const effortArg = args[0]?.toLowerCase();
      const info = getModelEffortInfo(currentModel);

      if (!effortArg) {
        if (!info.supported) {
          return {
            handled: true,
            message: `Reasoning effort is not supported by model '${state.model}'.\nRun /model to see which models support effort (marked "effort").`,
          };
        }

        if (state.openSelector) {
          // Only the levels this model supports; the catalog maps each to a native value.
          const effortItems = effortPickerItems(currentModel).map((item) => ({
            ...item,
            badge:
              item.id === state.status.effort
                ? ["★ current", item.badge].filter(Boolean).join(" · ")
                : item.badge,
          }));

          const picked = await state.openSelector(
            `Select Reasoning Effort for ${state.model}`,
            effortItems,
          );
          if (picked?.id) {
            state.status.effort = picked.id;
            const saved = await updateUserSettings({ model: { effort: picked.id } });
            return {
              handled: true,
              message: `✓ Reasoning effort updated to: ${picked.id}${settingsWriteNote(saved)}`,
            };
          }
          return { handled: true };
        }

        const extrasStr =
          info.nativeExtras && info.nativeExtras.length > 0
            ? ` (extras: ${info.nativeExtras.join(", ")})`
            : "";
        const levelsStr = `${info.supportedLevels.join(", ")}${extrasStr}`;
        return {
          handled: true,
          message: [
            `Reasoning Effort for ${state.model}:`,
            `  Active level:   ${state.status.effort ?? info.defaultLevel ?? "medium"}`,
            `  Allowed levels: ${levelsStr}`,
            `  Native mapping: ${info.param}`,
            "",
            "Usage: /effort <minimal | low | medium | high | max>",
          ].join("\n"),
        };
      }

      if (!info.supported) {
        return {
          handled: true,
          message: `Reasoning effort is not supported by model '${state.model}'.`,
        };
      }

      const val = validateEffortLevel(currentModel, effortArg);
      if (!val.valid) {
        return {
          handled: true,
          message:
            val.error ??
            `Invalid effort level '${effortArg}'. Allowed: minimal, low, medium, high, max`,
        };
      }

      state.status.effort = effortArg;
      const saved = await updateUserSettings({ model: { effort: effortArg } });

      let respMsg = `✓ Reasoning effort updated to: ${effortArg} (native: ${val.mappedNative})${settingsWriteNote(saved)}`;
      if (currentModel?.provider === "anthropic") {
        respMsg += "\nNote: changing effort may reduce prompt cache hits for the next request.";
      }
      return { handled: true, message: respMsg };
    }

    case "/login": {
      let provId = args[0]?.toLowerCase();
      const noVerify = args.includes("--no-verify");
      const directKey = args.slice(1).find((a) => !a.startsWith("--"));

      if (!provId && state.openSelector) {
        const ready = await readyProviders();
        const provChoices = providerPickerItems(
          new ModelCatalog({ registry: defaultRegistry, loadCache: true }),
          defaultRegistry,
          (id) => ready.has(id),
        );
        const picked = await state.openSelector("Select Provider to Configure", provChoices);
        if (!picked?.id) return { handled: true };
        provId = picked.id;
      }

      const providerList = hostedProviders(defaultRegistry)
        .map((p) => p.id)
        .join(", ");
      if (!provId) {
        return {
          handled: true,
          message: `Usage: /login <provider> [key]
Providers: ${providerList}`,
        };
      }
      const def = defaultRegistry.get(provId);
      if (!def) {
        return {
          handled: true,
          message: `Unknown provider '${provId}'.
Providers: ${providerList}`,
        };
      }
      if (def.authType === "none") {
        return {
          handled: true,
          message: `${def.name} is a local server and needs no key. Pick its model with /model.`,
        };
      }

      const envVars = PROVIDER_ENV_VARS[provId] ?? [];
      const envVarName = envVars[0] ?? `${provId.toUpperCase()}_API_KEY`;
      let apiKey = directKey;
      let rejection = "";
      // Typed keys are re-prompted when the provider rejects them; a key given on the
      // command line gets one attempt.
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!apiKey && state.openTextInput) {
          const input = await state.openTextInput(
            `Enter API Key for ${provId}${rejection ? ` (${rejection})` : ""}`,
            { masked: true, placeholder: `Paste key here (or set ${envVarName})` },
          );
          if (!input) return { handled: true, message: "Login cancelled." };
          apiKey = input.trim();
        }
        if (!apiKey) {
          return {
            handled: true,
            message: `No key given. Set ${envVarName} in your environment, or pipe it in: <key-source> | rylow auth login ${provId} --with-key-stdin`,
          };
        }

        const val = validateKeyFormat(provId, apiKey);
        if (!val.valid) {
          state.committedLines.push([
            {
              text: `Warning: ${val.hint ?? "Unrecognized key format"}`,
              style: "status.segment.ctx.warn",
            },
          ]);
        }

        if (!noVerify) {
          const check = await verifyApiKey(def, apiKey, state.fetchFn);
          if (!check.ok && check.rejected) {
            if (!directKey && state.openTextInput && attempt < 2) {
              rejection = check.message;
              apiKey = undefined;
              continue;
            }
            return {
              handled: true,
              message: `${check.message}. The key was not saved. Check it and run /login ${provId} again.`,
            };
          }
          if (!check.ok) {
            state.committedLines.push([
              {
                text: `Warning: ${check.message}. Saving it anyway (use --no-verify to skip the check).`,
                style: "status.segment.ctx.warn",
              },
            ]);
          }
        }
        break;
      }
      if (!apiKey) return { handled: true, message: "Login cancelled." };

      try {
        // Do not copy the key into process.env: it would leak into every child
        // process the agent spawns. The model client resolves stored keys itself.
        const res = await defaultCredentialManager.store(provId, apiKey);
        return {
          handled: true,
          message: `✓ Saved credential for ${provId} in ${res.source} (${res.fingerprint}). Ready to use!`,
        };
      } catch (err) {
        return { handled: true, message: `Failed to save credential: ${(err as Error).message}` };
      }
    }

    case "/logout": {
      let provId = args[0]?.toLowerCase();
      if (!provId && state.openSelector) {
        const statuses = await defaultCredentialManager.getStatus();
        // Only saved keys can be removed; a key from the environment is not ours to delete.
        const configured = statuses.filter((s) => s.hasCredential && s.source !== "env");
        if (configured.length === 0) {
          return { handled: true, message: "No saved keys to remove." };
        }
        const choices: SelectorItem<string>[] = configured.map((c) => ({
          id: c.providerId,
          label: c.providerId,
          badge: c.source,
        }));
        const picked = await state.openSelector("Remove the saved key for", choices);
        if (!picked?.id) return { handled: true };
        provId = picked.id;
      }

      if (!provId) {
        return { handled: true, message: "Usage: /logout <provider>" };
      }

      if (!defaultRegistry.get(provId)) {
        const near = closestId(
          provId,
          defaultRegistry.list().map((p) => p.id),
        );
        return {
          handled: true,
          message: `Unknown provider '${provId}'.${near ? ` Did you mean ${near}?` : ""}`,
        };
      }

      const removed = await defaultCredentialManager.delete(provId);
      // The user's own environment variables are never changed: only report them.
      const remainingEnv = defaultCredentialManager.hasEnvCredential(provId);
      const envNote = remainingEnv
        ? `\n${remainingEnv} is still set in your environment, so ${provId} stays usable. Unset it in your shell to stop using it.`
        : "";
      if (!removed.deletedFromKeychain && !removed.deletedFromFile) {
        return { handled: true, message: `No saved key for ${provId}.${envNote}` };
      }
      return { handled: true, message: `✓ Removed the saved key for ${provId}.${envNote}` };
    }

    case "/settings":
      return handleSettings(ctx);

    case "/platform":
    case "/provider":
      return pickProvider(ctx);

    case "/mode": {
      // "/mode auto" applies to this chat; "/mode auto --save" also makes it the default.
      const save = args.includes("--save");
      const modeArg = args.find((a) => !a.startsWith("--"))?.toLowerCase() as
        | ApprovalMode
        | undefined;

      const apply = async (mode: ApprovalMode, remember: boolean): Promise<SlashCommandResult> => {
        if (mode === "yolo" && state.allowYolo !== true) {
          return { handled: true, message: YOLO_DISABLED_MESSAGE };
        }
        state.mode = mode;
        state.status.mode = mode;
        let note = "";
        if (remember) {
          const saved = await updateUserSettings({ permissions: { mode } });
          note = ` (saved as default)${settingsWriteNote(saved)}`;
        }
        return {
          handled: true,
          message: `✓ Approval mode updated to: ${mode}. ${MODE_DESCRIPTIONS[mode]}${note}`,
        };
      };

      if (modeArg) {
        if (!VALID_MODES.includes(modeArg)) {
          return {
            handled: true,
            message: `Invalid mode '${modeArg}'. Valid modes: ${VALID_MODES.join(", ")}`,
          };
        }
        return apply(modeArg, save);
      }
      if (state.openSelector) {
        // One list: the top group changes this chat, the bottom group also remembers the choice.
        const modes = selectableModes(state);
        const picked = await state.openSelector("Choose a mode", [
          ...modes.map((m) => ({
            id: m,
            label: m,
            group: "For this chat",
            badge: m === state.mode ? "★ current" : undefined,
            description: MODE_DESCRIPTIONS[m],
          })),
          ...modes.map((m) => ({
            id: `save:${m}`,
            label: m,
            group: "For this chat and as my default",
            description: MODE_DESCRIPTIONS[m],
          })),
        ]);
        if (!picked?.id) return { handled: true };
        const remember = picked.id.startsWith("save:");
        return apply((remember ? picked.id.slice(5) : picked.id) as ApprovalMode, remember);
      }
      return {
        handled: true,
        message: `Current approval mode: ${state.mode}. ${MODE_DESCRIPTIONS[state.mode]}`,
      };
    }

    default:
      return undefined;
  }
}
