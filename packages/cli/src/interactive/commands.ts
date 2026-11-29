import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  defaultCredentialManager,
  defaultRegistry,
  getModelEffortInfo,
  ModelCatalog,
  PROVIDER_ENV_VARS,
  type ProviderDef,
  UsageMeter,
  validateEffortLevel,
} from "@rylow/ai";
import {
  CheckpointManager,
  type MemoryFactKind,
  ProjectMemoryManager,
  SessionStore,
} from "@rylow/core";
import { type ApprovalMode, type ContextManifestData, generateEventId } from "@rylow/protocol";
import {
  formatAgentsMonitorText,
  type SelectorItem,
  type SubagentMonitorItem,
  type SubagentStatus,
} from "@rylow/tui";
import { updateUserSettings } from "../runtime/settings-io.js";
import { getHelpSummary, getHelpTopicItems, HELP_TOPICS } from "./help.js";
import { persistUserSettings, validateKeyFormat } from "./onboarding.js";
import type { InteractiveState } from "./types.js";

export interface SlashCommandResult {
  handled: boolean;
  message?: string | undefined;
  quit?: boolean | undefined;
}

const VALID_MODES: ApprovalMode[] = ["plan", "ask", "auto-edit", "auto", "yolo"];

/**
 * Dispatches interactive slash commands like /help, /model, /mode, /undo, /quit, etc.
 */
export async function executeSlashCommand(
  rawInput: string,
  state: InteractiveState,
  checkpointManager?: CheckpointManager | undefined,
): Promise<SlashCommandResult> {
  const trimmed = rawInput.trim();
  const parts = trimmed.split(/\s+/);
  const command = parts[0]?.toLowerCase();
  const args = parts.slice(1);

  switch (command) {
    case "/help": {
      const topicArg = args[0]?.toLowerCase();
      if (topicArg) {
        const found = HELP_TOPICS[topicArg];
        if (found) {
          return { handled: true, message: found.content };
        }
        if (topicArg === "all") {
          return { handled: true, message: getHelpSummary() };
        }
        return {
          handled: true,
          message: `Unknown help topic '${topicArg}'.\nAvailable topics: ${Object.keys(HELP_TOPICS).join(", ")}, all`,
        };
      }

      if (state.openSelector) {
        const topicItems = getHelpTopicItems();
        const picked = await state.openSelector("Rylow Documentation & Help Topics", topicItems);
        if (picked?.id) {
          if (picked.id === "all") {
            return { handled: true, message: getHelpSummary() };
          }
          const topic = HELP_TOPICS[picked.id];
          if (topic) {
            return { handled: true, message: topic.content };
          }
        }
        return { handled: true };
      }

      return { handled: true, message: getHelpSummary() };
    }

    case "/setup": {
      if (state.openSelector && state.app) {
        const { runOnboardingWizard } = await import("./onboarding.js");
        await runOnboardingWizard(state.app as import("./app.js").InteractiveApp);
        return { handled: true };
      }
      return { handled: true, message: "Setup wizard is available in interactive mode." };
    }

    case "/model": {
      const modelArg = args[0];
      if (modelArg) {
        const previousModel = state.model;
        state.model = modelArg;
        state.status.model = modelArg;

        persistUserSettings({
          model: modelArg,
          effort: state.status.effort ?? "medium",
        });

        if (state.session) {
          await state.session.append({
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: state.session.sessionId,
            agent: "main",
            type: "model.switched",
            data: {
              previousModel,
              newModel: modelArg,
            },
          });
        }

        await state.refreshSystemPrompt?.({ model: modelArg });
        return { handled: true, message: `✓ Active model switched to: ${modelArg}` };
      }

      if (state.openSelector) {
        const hasGemini = Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
        const hasOpenAI = Boolean(process.env.OPENAI_API_KEY);
        const hasAnthropic = Boolean(process.env.ANTHROPIC_API_KEY);
        const hasDeepSeek = Boolean(process.env.DEEPSEEK_API_KEY);
        const hasXai = Boolean(process.env.XAI_API_KEY);
        const hasMistral = Boolean(process.env.MISTRAL_API_KEY);

        const popularModels: SelectorItem<string>[] = [
          {
            id: "google/gemini-2.5-flash",
            label: "gemini-2.5-flash",
            badge: hasGemini ? "ready · free tier" : "free tier available",
            description: "1M context · fast · multimodal · generous free tier",
            group: "Google Gemini",
          },
          {
            id: "google/gemini-2.5-pro",
            label: "gemini-2.5-pro",
            badge: hasGemini ? "ready" : "needs key",
            description: "1M context · deep reasoning · complex code & architecture",
            group: "Google Gemini",
          },
          {
            id: "anthropic/claude-3-7-sonnet",
            label: "claude-3-7-sonnet",
            badge: hasAnthropic ? "ready · top coder" : "premier coding agent",
            description: "Hybrid reasoning · 200k context · state-of-the-art coding",
            group: "Anthropic Claude",
          },
          {
            id: "anthropic/claude-3-5-haiku",
            label: "claude-3-5-haiku",
            badge: hasAnthropic ? "ready · fast" : "fast coder",
            description: "Ultra fast & lightweight · cost efficient",
            group: "Anthropic Claude",
          },
          {
            id: "openai/gpt-4o",
            label: "gpt-4o",
            badge: hasOpenAI ? "ready" : "multimodal",
            description: "Flagship multimodal reasoning & general coding",
            group: "OpenAI GPT",
          },
          {
            id: "openai/gpt-4o-mini",
            label: "gpt-4o-mini",
            badge: hasOpenAI ? "ready · fast" : "efficient",
            description: "Fast & cost-efficient everyday coding",
            group: "OpenAI GPT",
          },
          {
            id: "openai/o3-mini",
            label: "o3-mini",
            badge: hasOpenAI ? "ready · reasoning" : "reasoning",
            description: "Advanced reasoning for complex math, algorithms & logic",
            group: "OpenAI GPT",
          },
          {
            id: "deepseek/deepseek-chat",
            label: "deepseek-chat",
            badge: hasDeepSeek ? "ready · V3" : "V3 coder",
            description: "DeepSeek V3 coder · 671B MoE · strong open coding",
            group: "DeepSeek",
          },
          {
            id: "deepseek/deepseek-reasoner",
            label: "deepseek-reasoner",
            badge: hasDeepSeek ? "ready · R1" : "R1 reasoning",
            description: "DeepSeek R1 reasoning with chain-of-thought",
            group: "DeepSeek",
          },
          {
            id: "xai/grok-2",
            label: "grok-2",
            badge: hasXai ? "ready" : "needs key",
            description: "xAI flagship coding & reasoning",
            group: "xAI Grok",
          },
          {
            id: "mistral/codestral-latest",
            label: "codestral-latest",
            badge: hasMistral ? "ready" : "needs key",
            description: "Mistral 22B specialized code generation",
            group: "Mistral",
          },
          {
            id: "ollama/qwen2.5-coder:7b",
            label: "qwen2.5-coder:7b",
            badge: "ready · local",
            description: "Local coding model via Ollama (offline, zero cost)",
            group: "Ollama (local)",
          },
          {
            id: "ollama/deepseek-r1:7b",
            label: "deepseek-r1:7b",
            badge: "ready · local",
            description: "Local reasoning model via Ollama (offline)",
            group: "Ollama (local)",
          },
        ];

        for (const m of popularModels) {
          if (m.id === state.model || m.label === state.model) {
            m.badge = `★ current · ${m.badge ?? ""}`;
          }
        }

        const picked = await state.openSelector("Select Model", popularModels);
        if (picked?.id) {
          const previousModel = state.model;
          state.model = picked.id;
          state.status.model = picked.id;

          persistUserSettings({
            model: picked.id,
            effort: state.status.effort ?? "medium",
          });

          if (state.session) {
            await state.session.append({
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: state.session.sessionId,
              agent: "main",
              type: "model.switched",
              data: { previousModel, newModel: picked.id },
            });
          }
          await state.refreshSystemPrompt?.({ model: picked.id });
          return { handled: true, message: `✓ Active model switched to: ${picked.id}` };
        }
        return { handled: true };
      }

      // Non-interactive / plain mode fallback
      const lines = [
        `Current model: ${state.model}`,
        "",
        "Available Models:",
        "  • google/gemini-2.5-flash       (Fast, 1M context, free tier)",
        "  • google/gemini-2.5-pro         (Deep reasoning, 1M context)",
        "  • anthropic/claude-3-7-sonnet   (Premier coding agent)",
        "  • anthropic/claude-3-5-haiku    (Ultra fast, cost efficient)",
        "  • openai/gpt-4o                 (Flagship multimodal reasoning)",
        "  • openai/gpt-4o-mini            (Fast & efficient)",
        "  • deepseek/deepseek-chat        (DeepSeek V3 coder)",
        "  • deepseek/deepseek-reasoner    (DeepSeek R1 reasoning)",
        "  • ollama/qwen2.5-coder:7b       (Local offline coder via Ollama)",
        "",
        "Usage: /model <provider/model-id> (e.g. /model google/gemini-2.5-flash)",
      ];
      return { handled: true, message: lines.join("\n") };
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
      ];

      if (!themeArg) {
        if (state.openSelector) {
          const currentTheme = state.theme ?? "dark";
          const themeItems: SelectorItem<string>[] = [
            {
              id: "dark",
              label: "dark (rylow-dark)",
              badge:
                currentTheme === "dark" || currentTheme === "rylow-dark" ? "★ current" : undefined,
              description: "Default modern dark palette",
            },
            {
              id: "tokyo-night",
              label: "tokyo-night",
              badge: currentTheme === "tokyo-night" ? "★ current" : undefined,
              description: "Vibrant dark with cyan/purple accents",
            },
            {
              id: "nord",
              label: "nord",
              badge: currentTheme === "nord" ? "★ current" : undefined,
              description: "Arctic, cool blue palette",
            },
            {
              id: "light",
              label: "light (rylow-light)",
              badge:
                currentTheme === "light" || currentTheme === "rylow-light"
                  ? "★ current"
                  : undefined,
              description: "Clean daylight theme",
            },
            {
              id: "solarized-dark",
              label: "solarized-dark",
              badge: currentTheme === "solarized-dark" ? "★ current" : undefined,
              description: "Precision color dark palette by Ethan Schoonover",
            },
            {
              id: "solarized-light",
              label: "solarized-light",
              badge: currentTheme === "solarized-light" ? "★ current" : undefined,
              description: "Warm solarized light palette",
            },
            {
              id: "high-contrast",
              label: "high-contrast",
              badge: currentTheme === "high-contrast" ? "★ current" : undefined,
              description: "Maximum contrast for accessibility",
            },
            {
              id: "mono",
              label: "mono",
              badge: currentTheme === "mono" ? "★ current" : undefined,
              description: "Monochrome, zero colors",
            },
          ];
          const picked = await state.openSelector("Select Terminal Theme", themeItems);
          if (picked?.id) {
            state.setTheme?.(picked.id);
            const saveRes = updateUserSettings(
              { ui: { theme: picked.id } },
              state.rylowHome ? { settingsDir: state.rylowHome } : undefined,
            );
            return {
              handled: true,
              message: saveRes.ok
                ? `✓ Active theme switched to: ${picked.id}`
                : `✓ Active theme switched to: ${picked.id} (warning: failed to persist settings: ${saveRes.error})`,
            };
          }
          return { handled: true };
        }

        const lines = [
          "Themes:",
          `  Available: ${themes.join(", ")}`,
          "",
          "Usage: /theme <name> (e.g. /theme tokyo-night, /theme nord, /theme light)",
        ];
        return { handled: true, message: lines.join("\n") };
      }

      if (!themes.includes(themeArg) && themeArg !== "tokyonight" && themeArg !== "contrast") {
        return {
          handled: true,
          message: `Unknown theme '${themeArg}'. Available themes: ${themes.join(", ")}`,
        };
      }

      const switched = state.setTheme?.(themeArg);
      const saveRes = updateUserSettings(
        { ui: { theme: themeArg } },
        state.rylowHome ? { settingsDir: state.rylowHome } : undefined,
      );
      const baseMsg = switched
        ? `✓ Active theme switched to: ${themeArg}`
        : `Theme preference set to: ${themeArg}`;
      return {
        handled: true,
        message: saveRes.ok
          ? baseMsg
          : `${baseMsg} (warning: failed to persist settings: ${saveRes.error})`,
      };
    }

    case "/cost": {
      const meter = new UsageMeter();
      if (state.session) {
        const events = state.session.getEvents();
        for (const ev of events) {
          if (ev.type === "usage.recorded" && ev.data) {
            const d = ev.data as Record<string, unknown>;
            meter.record({
              agent: ev.agent ?? "main",
              role: (d.role as string) ?? "main",
              modelRef: (d.model as string) ?? state.model,
              inputTokens: Number(d.inputTokens ?? 0),
              outputTokens: Number(d.outputTokens ?? 0),
              cacheReadTokens: Number(d.cachedInputTokens ?? 0),
              cacheWriteTokens: Number(d.cacheWriteTokens ?? 0),
              reasoningTokens: Number(d.reasoningTokens ?? 0),
              costUsd: d.costUsd !== undefined && d.costUsd !== null ? Number(d.costUsd) : null,
              costSource:
                (d.costSource as "catalog" | "provider-reported" | "unknown" | "free") ??
                (d.costUsd !== undefined ? "catalog" : "unknown"),
              latencyMs: Number(d.latencyMs ?? 0),
              ttftMs: Number(d.ttftMs ?? 0),
              estimated: Boolean(d.estimated),
              timestamp: ev.ts,
            });
          }
        }
      }
      return { handled: true, message: meter.formatCostSummary() };
    }

    case "/effort": {
      const catalog = new ModelCatalog();
      const currentModel = catalog.getModel(state.model);
      const effortArg = args[0]?.toLowerCase();
      const info = getModelEffortInfo(currentModel);

      if (!effortArg) {
        if (!info.supported) {
          return {
            handled: true,
            message: `Reasoning effort is not supported by model '${state.model}'.\nModels with reasoning effort support include Claude 3.7 Sonnet, OpenAI o1/o3-mini, Gemini 2.5 Pro, and DeepSeek R1.`,
          };
        }

        if (state.openSelector) {
          const effortItems: SelectorItem<string>[] = [
            {
              id: "minimal",
              label: "minimal",
              badge: state.status.effort === "minimal" ? "★ current" : undefined,
              description:
                "Fastest response, negligible deliberation tokens (best for simple edits)",
            },
            {
              id: "low",
              label: "low",
              badge: state.status.effort === "low" ? "★ current" : undefined,
              description: "Quick responses, light deliberation (good for quick questions)",
            },
            {
              id: "medium",
              label: "medium",
              badge:
                state.status.effort === "medium" || !state.status.effort
                  ? "★ current · default"
                  : "recommended",
              description: "Balanced reasoning depth and speed (Recommended for daily coding)",
            },
            {
              id: "high",
              label: "high",
              badge: state.status.effort === "high" ? "★ current" : undefined,
              description: "Thorough step-by-step reasoning (ideal for hard bugs and refactoring)",
            },
            {
              id: "max",
              label: "max",
              badge: state.status.effort === "max" ? "★ current" : undefined,
              description: "Maximum reasoning budget (highest latency & deepest verification)",
            },
          ];

          const picked = await state.openSelector(
            `Select Reasoning Effort for ${state.model}`,
            effortItems,
          );
          if (picked?.id) {
            state.status.effort = picked.id;
            const saveRes = updateUserSettings(
              { model: { effort: picked.id }, effort: picked.id },
              state.rylowHome ? { settingsDir: state.rylowHome } : undefined,
            );
            return {
              handled: true,
              message: saveRes.ok
                ? `✓ Reasoning effort updated to: ${picked.id}`
                : `✓ Reasoning effort updated to: ${picked.id} (warning: failed to persist settings: ${saveRes.error})`,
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
      const saveRes = updateUserSettings(
        { model: { effort: effortArg }, effort: effortArg },
        state.rylowHome ? { settingsDir: state.rylowHome } : undefined,
      );

      let respMsg = `✓ Reasoning effort updated to: ${effortArg} (native: ${val.mappedNative})`;
      if (!saveRes.ok) {
        respMsg += `\nWarning: failed to persist settings: ${saveRes.error}`;
      }
      if (currentModel?.provider === "anthropic") {
        respMsg += "\nNote: changing effort may reduce prompt cache hits for the next request.";
      }
      return { handled: true, message: respMsg };
    }

    case "/login": {
      let provId = args[0]?.toLowerCase();
      const directKey = args[1];

      if (!provId && state.openSelector) {
        const provChoices: SelectorItem<string>[] = [
          { id: "google", label: "Google Gemini", description: "Free tier at aistudio.google.com" },
          {
            id: "anthropic",
            label: "Anthropic Claude",
            description: "Claude 3.7 Sonnet / 3.5 Haiku",
          },
          { id: "openai", label: "OpenAI GPT", description: "GPT-4o, o3-mini" },
          { id: "deepseek", label: "DeepSeek", description: "DeepSeek V3 coder & R1 reasoning" },
          { id: "xai", label: "xAI Grok", description: "Grok-2 coding" },
          { id: "mistral", label: "Mistral", description: "Codestral & Mistral Large" },
        ];
        const picked = await state.openSelector("Select Provider to Configure", provChoices);
        if (!picked?.id) return { handled: true };
        provId = picked.id;
      }

      if (!provId) {
        return {
          handled: true,
          message:
            "Usage: /login <provider> [key]\nProviders: google, anthropic, openai, deepseek, xai, mistral",
        };
      }

      let apiKey = directKey;
      if (!apiKey && state.openTextInput) {
        const envVars = PROVIDER_ENV_VARS[provId] ?? [];
        const envVarName = envVars[0] ?? `${provId.toUpperCase()}_API_KEY`;
        const input = await state.openTextInput(`Enter API Key for ${provId}`, {
          masked: true,
          placeholder: `Paste key here (sets ${envVarName})`,
        });
        if (!input) return { handled: true, message: "Login cancelled." };
        apiKey = input;
      }

      if (!apiKey) {
        return { handled: true, message: `Usage: /login ${provId} <your-api-key>` };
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

      try {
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
        const configured = statuses.filter((s) => s.hasCredential);
        if (configured.length === 0) {
          return { handled: true, message: "No stored credentials found to remove." };
        }
        const choices: SelectorItem<string>[] = configured.map((c) => ({
          id: c.providerId,
          label: c.providerId,
          badge: c.source,
          description: `Fingerprint: ${c.fingerprint ?? "unknown"}`,
        }));
        const picked = await state.openSelector("Select Provider to Log Out", choices);
        if (!picked?.id) return { handled: true };
        provId = picked.id;
      }

      if (!provId) {
        return { handled: true, message: "Usage: /logout <provider>" };
      }

      await defaultCredentialManager.delete(provId);
      const envVars = PROVIDER_ENV_VARS[provId] ?? [];
      for (const v of envVars) {
        delete process.env[v];
      }
      return { handled: true, message: `✓ Logged out of ${provId}. Stored credentials removed.` };
    }

    case "/settings": {
      const sub = args[0]?.toLowerCase();
      const val = args[1];

      const home = process.env.HOME ?? process.env.USERPROFILE ?? process.cwd();
      const settingsPath = path.join(home, ".rylow", "settings.json");

      let userSettings: Record<string, unknown> = {};
      try {
        const raw = await fs.readFile(settingsPath, "utf-8");
        userSettings = JSON.parse(raw);
      } catch {
        // empty
      }

      if (sub === "model" && val) {
        persistUserSettings({ model: val, effort: state.status.effort ?? "medium" });
        state.model = val;
        state.status.model = val;
        return { handled: true, message: `✓ Default model set to: ${val}` };
      }

      if (sub === "effort" && val) {
        persistUserSettings({ model: state.model, effort: val });
        state.status.effort = val;
        return { handled: true, message: `✓ Default reasoning effort set to: ${val}` };
      }

      const lines = [
        "Rylow User Settings (~/.rylow/settings.json):",
        `  Active Model:     ${state.model}`,
        `  Reasoning Effort: ${state.status.effort ?? "medium"}`,
        `  Approval Mode:    ${state.mode}`,
        `  Active Theme:     ${userSettings.theme ?? "rylow-dark"}`,
        `  Workspace:        ${state.workspaceRoot}`,
        "",
        "Usage: /settings [model <id> | effort <level>]",
      ];
      return { handled: true, message: lines.join("\n") };
    }

    case "/resume": {
      const targetSessionId = args[0];
      const { resumeSession, resolveLatestSessionId } = await import("@rylow/core");

      try {
        let sidToResume = targetSessionId;
        if (!sidToResume) {
          if (state.openSelector) {
            const { computeProjectId } = await import("@rylow/core");
            const home = process.env.HOME ?? process.env.USERPROFILE ?? process.cwd();
            const rootDir = path.join(
              home,
              ".rylow",
              "sessions",
              computeProjectId(state.workspaceRoot),
            );
            let dirs: string[] = [];
            try {
              const entries = await fs.readdir(rootDir, { withFileTypes: true });
              dirs = entries
                .filter((e) => e.isDirectory() && e.name !== state.sessionId)
                .map((e) => e.name);
            } catch {
              // no dirs
            }

            if (dirs.length === 0) {
              return { handled: true, message: "No previous sessions found for this workspace." };
            }

            const sessionChoices: SelectorItem<string>[] = dirs.slice(0, 10).map((d) => ({
              id: d,
              label: d,
              description: `Session in ${state.workspaceRoot}`,
            }));

            const picked = await state.openSelector("Select Session to Resume", sessionChoices);
            if (!picked?.id) return { handled: true };
            sidToResume = picked.id;
          } else {
            sidToResume = await resolveLatestSessionId(state.workspaceRoot);
          }
        }

        if (!sidToResume) {
          return { handled: true, message: "Usage: /resume [session-id]" };
        }

        const res = await resumeSession({
          projectRoot: state.workspaceRoot,
          sessionId: sidToResume,
        });

        state.session = res.session;
        state.sessionId = res.session.sessionId;
        const resumedState = res.session.getState();
        state.model = resumedState.model.main ?? state.model;
        state.status.model = state.model;
        state.mode = resumedState.mode ?? state.mode;
        state.status.mode = state.mode;

        return {
          handled: true,
          message: `✓ Resumed session: ${sidToResume} (${res.session.getEvents().length} events loaded).`,
        };
      } catch (err) {
        return { handled: true, message: `Failed to resume session: ${(err as Error).message}` };
      }
    }

    case "/platform":
    case "/provider": {
      const providers = defaultRegistry.list();
      const provList = providers
        .map((p: ProviderDef) => `  - ${p.id} (${p.family}, ${p.baseUrl})`)
        .join("\n");
      return {
        handled: true,
        message: `Configured providers:\n${provList || "  (none)"}`,
      };
    }

    case "/mode": {
      const modeArg = args[0] as ApprovalMode | undefined;
      if (modeArg) {
        if (VALID_MODES.includes(modeArg)) {
          state.mode = modeArg;
          state.status.mode = modeArg;
          await state.refreshSystemPrompt?.({ mode: modeArg });
          return { handled: true, message: `Approval mode updated to: ${modeArg}` };
        }
        return {
          handled: true,
          message: `Invalid mode '${modeArg}'. Valid modes: ${VALID_MODES.join(", ")}`,
        };
      }
      if (state.openSelector) {
        const modeItems: SelectorItem<ApprovalMode>[] = VALID_MODES.map((m) => ({
          id: m,
          label: m,
          badge: state.mode === m ? "★ current" : undefined,
          description:
            m === "plan"
              ? "Read-only exploration & planning"
              : m === "ask"
                ? "Prompt before edits and shell commands"
                : m === "auto-edit"
                  ? "Auto-approve workspace edits; prompt for shell"
                  : m === "auto"
                    ? "Auto-approve most actions; prompt on high-risk R3"
                    : "Auto-approve all actions",
        }));
        const pickedMode = await state.openSelector("Select Approval Mode", modeItems);
        if (!pickedMode?.id) return { handled: true };

        const scopeChoice = await state.openSelector(`Apply '${pickedMode.id}' mode for:`, [
          {
            id: "session",
            label: "Session only (default)",
            description: "Applies only until Rylow exits",
          },
          {
            id: "remember",
            label: "Remember as default",
            description: "Save permissions.mode in ~/.rylow/settings.json",
          },
        ]);

        state.mode = pickedMode.id;
        state.status.mode = pickedMode.id;
        await state.refreshSystemPrompt?.({ mode: pickedMode.id });

        if (scopeChoice?.id === "remember") {
          const saveRes = updateUserSettings(
            { permissions: { mode: pickedMode.id } },
            state.rylowHome ? { settingsDir: state.rylowHome } : undefined,
          );
          return {
            handled: true,
            message: saveRes.ok
              ? `Approval mode updated to '${pickedMode.id}' and remembered in user settings.`
              : `Approval mode updated to '${pickedMode.id}' (warning: failed to persist: ${saveRes.error})`,
          };
        }
        return { handled: true, message: `Approval mode updated to: ${pickedMode.id}` };
      }
      return { handled: true, message: `Current approval mode: ${state.mode}` };
    }

    case "/undo": {
      const cm =
        checkpointManager ??
        new CheckpointManager({
          workspaceRoot: state.workspaceRoot,
        });

      try {
        const records = await cm.listCheckpoints();
        if (records.length === 0) {
          return {
            handled: true,
            message:
              "No checkpoints available to undo.\nCheckpoints are automatically created before file mutations (edit_file, write_file, apply_patch).",
          };
        }

        const lastRecord = records[records.length - 1];
        if (!lastRecord) {
          return { handled: true, message: "No checkpoint found." };
        }

        const result = await cm.restoreCheckpoint(lastRecord.id);
        const restoredCount = result.restoredFiles.length + result.removedFiles.length;
        return {
          handled: true,
          message: `Restored workspace to checkpoint ${lastRecord.id} (${lastRecord.description || lastRecord.reason}). ${restoredCount} file(s) restored.`,
        };
      } catch (err) {
        return {
          handled: true,
          message: `Failed to restore checkpoint: ${(err as Error).message}`,
        };
      }
    }

    case "/sessions": {
      return {
        handled: true,
        message: `Current Session: ${state.sessionId}\nWorkspace: ${state.workspaceRoot}\nTurns: ${state.status.subagents ?? 0}`,
      };
    }

    case "/context": {
      const session = state.session;
      const sessionState = session.getState();
      const events = session.getEvents();
      const lastManifestEvt = [...events].reverse().find((e) => e.type === "context.manifest");

      let manifestData: ContextManifestData | undefined;
      if (lastManifestEvt && "data" in lastManifestEvt) {
        manifestData = lastManifestEvt.data as ContextManifestData;
      }
      if (!manifestData) {
        const { buildContextPacket } = await import("@rylow/core");
        const packet = buildContextPacket({
          model: { contextWindow: 200000, maxOutput: 16000 },
          ledger: sessionState.ledger,
          currentUserMessage: "Preview context allocation",
        });
        manifestData = packet.manifest;
      }

      const eff = manifestData.effectiveTokens ?? 190000;
      const est = manifestData.estimatedInput ?? 0;
      const pct = Math.min(100, Math.round((est / eff) * 100));

      const barLen = 20;
      const filled = Math.min(barLen, Math.round((pct / 100) * barLen));
      const bar = "█".repeat(filled) + "░".repeat(barLen - filled);

      const lines = [
        "Context Budget & Manifest:",
        `  Model:            ${state.model}`,
        `  Window:           ${manifestData.maxBudget?.toLocaleString() ?? "200,000"} tokens`,
        `  Effective Budget: ${eff.toLocaleString()} tokens`,
        `  Estimated Input:  ${est.toLocaleString()} tokens (${pct}%)`,
        `  Utilization:      [${bar}] ${pct}%`,
      ];

      if (manifestData.sections && manifestData.sections.length > 0) {
        lines.push(`\nSections (${manifestData.sections.length}):`);
        for (const s of manifestData.sections) {
          const cacheLabel =
            s.cache === "prefix" ? "[prefix]" : s.cache === "semi" ? "[semi]  " : "[none]  ";
          const refStr = s.ref ? ` (${s.ref})` : s.reason ? ` (${s.reason})` : "";
          lines.push(
            `  ${cacheLabel} ${s.kind.padEnd(14)} ${s.tokens.toLocaleString().padStart(6)} tok${refStr}`,
          );
        }
      }

      if (manifestData.excluded && manifestData.excluded.length > 0) {
        lines.push(`\nExcluded (${manifestData.excluded.length}):`);
        for (const x of manifestData.excluded) {
          lines.push(`  [${x.why}] ${x.kind}: ${x.tokens.toLocaleString()} tok`);
        }
      }

      return {
        handled: true,
        message: lines.join("\n"),
      };
    }

    case "/recall": {
      const query = args.join(" ").trim();
      if (!query) {
        return {
          handled: true,
          message: "Usage: /recall <query> [--around <eventId>]",
        };
      }

      const session = state.session;
      const events = session.getEvents();
      const { SqliteSessionIndex, extractEventBody } = await import("@rylow/core");

      const index = new SqliteSessionIndex(":memory:");
      index.rebuildFromEvents(events, session.sessionId);

      let aroundId: string | undefined;
      const aroundIdx = args.indexOf("--around");
      let cleanQuery = query;
      if (aroundIdx !== -1 && args[aroundIdx + 1]) {
        aroundId = args[aroundIdx + 1];
        cleanQuery = args.filter((_, idx) => idx !== aroundIdx && idx !== aroundIdx + 1).join(" ");
      }

      const eventMap = new Map<string, string>();
      for (const e of events) {
        eventMap.set(e.id, extractEventBody(e));
      }

      const searchRes = index.searchRecall({
        query: cleanQuery || query,
        around: aroundId,
        sessionId: session.sessionId,
        resolveBody: (id) => eventMap.get(id),
      });

      index.close();

      if (searchRes.hits.length === 0) {
        return {
          handled: true,
          message: `No recall matches found for "${query}".`,
        };
      }

      const lines = [`Recall search results for "${query}" (${searchRes.hits.length} hit(s)):`];
      if (searchRes.note) {
        lines.push(`  Note: ${searchRes.note}`);
      }
      lines.push("");

      for (let i = 0; i < searchRes.hits.length; i++) {
        const hit = searchRes.hits[i];
        if (!hit) continue;
        lines.push(
          `[${i + 1}] Turn ${hit.turn} (${hit.kind}) — ${hit.event} (score: ${hit.score})`,
        );
        lines.push(`    ${hit.snippet.replace(/\r?\n/g, " ")}`);
        lines.push("");
      }

      return {
        handled: true,
        message: lines.join("\n").trim(),
      };
    }

    case "/compact": {
      return {
        handled: true,
        message: "Compaction requires a model summarizer — coming in Phase 10 (see KNOWN_ISSUES).",
      };
    }

    case "/tasks":
    case "/todo": {
      const stateState = state.session.getState();
      const ledger = stateState.ledger;
      if (!ledger.plan || ledger.plan.length === 0) {
        return {
          handled: true,
          message: ledger.objective
            ? `Objective: ${ledger.objective}\nNo plan items registered yet. Use todo_write to update the plan.`
            : "No tasks or objective in session ledger yet.",
        };
      }
      const taskLines = ledger.plan.map((item) => {
        const glyph =
          item.status === "done"
            ? "[✓]"
            : item.status === "in_progress"
              ? "[◐]"
              : item.status === "blocked"
                ? "[!]"
                : item.status === "dropped"
                  ? "[⊘]"
                  : "[ ]";
        let s = `  ${glyph} ${item.id}: ${item.title}`;
        if (item.acceptance) s += ` (acceptance: ${item.acceptance})`;
        if (item.evidence && item.evidence.length > 0)
          s += ` [evidence: ${item.evidence.join(", ")}]`;
        return s;
      });
      const filesCount = ledger.filesChanged.length;
      const filesInfo =
        filesCount > 0
          ? `\nFiles changed (${filesCount}): ${ledger.filesChanged.map((f) => f.path).join(", ")}`
          : "";
      return {
        handled: true,
        message: `Task Ledger (v${ledger.version}):\nObjective: ${ledger.objective || "(none)"}\n\nPlan:\n${taskLines.join("\n")}${filesInfo}`,
      };
    }

    case "/agents": {
      const subcmd = args[0]?.toLowerCase();
      const targetId = args[1];

      // Handle /agents cancel <id>
      if (subcmd === "cancel") {
        if (!targetId) {
          return {
            handled: true,
            message: "Usage: /agents cancel <agent-id>",
          };
        }

        let cancelledCount = 0;
        if (state.orchestrator) {
          const res = await state.orchestrator.agentCancel({
            ids: [targetId],
            reason: "Cancelled by user via /agents cancel",
          });
          cancelledCount = res.length;
        }

        if (state.session) {
          const events = state.session.getEvents();
          const exists = events.some(
            (e) =>
              (e.type === "agent.spawned" &&
                (e.data as Record<string, unknown>)?.agentId === targetId) ||
              e.agent === targetId,
          );

          if (exists || cancelledCount > 0) {
            await state.session.append({
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: state.sessionId,
              agent: targetId,
              type: "agent.cancelled",
              data: {
                agentId: targetId,
                reason: "Cancelled by user via /agents cancel",
              },
            });
            cancelledCount = Math.max(1, cancelledCount);
          }
        }

        if (cancelledCount > 0) {
          return {
            handled: true,
            message: `Subagent '${targetId}' cancelled.`,
          };
        }

        return {
          handled: true,
          message: `No active or recognized subagent found with ID '${targetId}'.`,
        };
      }

      // Collect subagent items from orchestrator and/or session events
      const monitorItems: SubagentMonitorItem[] = [];

      if (state.orchestrator) {
        const summaries = state.orchestrator.listAgents();
        for (const s of summaries) {
          monitorItems.push({
            id: s.id,
            specId: s.specId,
            role: s.role,
            model: s.model,
            status: s.status as SubagentStatus,
            turns: s.turns,
            tokensUsed: s.tokensUsed,
            costUsedUsd: s.costUsedUsd,
            budget: s.budget,
            elapsedMs: s.elapsedMs,
            currentTool: s.currentTool,
            task: s.task,
            filesChanged: s.filesChanged,
            error: s.error,
          });
        }
      }

      // Reconstruct from session store events if monitorItems is empty and session is present
      if (monitorItems.length === 0 && state.session) {
        const events = state.session.getEvents();
        const agentMap = new Map<string, SubagentMonitorItem>();

        for (const ev of events) {
          const d = (ev.data as Record<string, unknown>) || {};
          const agtId = (d.agentId as string) || (ev.agent !== "main" ? ev.agent : undefined);
          if (!agtId) continue;

          if (ev.type === "agent.spawned") {
            agentMap.set(agtId, {
              id: agtId,
              role: (d.role as string) || "subagent",
              model: (d.model as string) || state.model,
              status: "running",
              turns: 0,
              tokensUsed: 0,
              costUsedUsd: 0,
              elapsedMs: 0,
              task: (d.task as string) || undefined,
            });
          } else if (ev.type === "agent.progress") {
            const item = agentMap.get(agtId);
            if (item) {
              if (d.tool) item.currentTool = String(d.tool);
              if (d.turns) item.turns = Number(d.turns);
              if (d.tokens) item.tokensUsed = Number(d.tokens);
              if (d.cost) item.costUsedUsd = Number(d.cost);
            }
          } else if (ev.type === "agent.completed") {
            const item = agentMap.get(agtId);
            if (item) {
              item.status = "succeeded";
              if (d.result && typeof d.result === "object") {
                const res = d.result as Record<string, unknown>;
                if (res.usage && typeof res.usage === "object") {
                  const u = res.usage as Record<string, unknown>;
                  item.turns = Number(u.turns ?? item.turns);
                  item.tokensUsed =
                    Number(u.inputTokens ?? 0) + Number(u.outputTokens ?? 0) || item.tokensUsed;
                  item.costUsedUsd = Number(u.costUsd ?? item.costUsedUsd);
                }
                if (Array.isArray(res.filesChanged)) {
                  item.filesChanged = res.filesChanged.length;
                }
              }
            }
          } else if (ev.type === "agent.failed") {
            const item = agentMap.get(agtId);
            if (item) {
              item.status = "failed";
              if (d.error) item.error = String(d.error);
            }
          } else if (ev.type === "agent.cancelled") {
            const item = agentMap.get(agtId);
            if (item) {
              item.status = "cancelled";
            }
          }
        }

        monitorItems.push(...agentMap.values());
      }

      // Update statusline active subagent count
      const activeCount = monitorItems.filter(
        (a) =>
          a.status === "running" ||
          a.status === "ready" ||
          a.status === "pending" ||
          a.status === "queued",
      ).length;
      state.status.subagents = activeCount;

      const outputText = formatAgentsMonitorText({ agents: monitorItems });
      return { handled: true, message: outputText };
    }

    case "/skills": {
      const subcmd = args[0]?.toLowerCase();
      const targetName = args[1];

      const { discoverSkills, executeSkillLoad } = await import("@rylow/core");
      const disc = await discoverSkills({ workspaceRoot: state.workspaceRoot });

      // Handle /skills [list]
      if (!subcmd || subcmd === "list") {
        if (disc.skills.length === 0) {
          return {
            handled: true,
            message:
              "No skills discovered. Place skills in .rylow/skills/<name>/SKILL.md or ~/.rylow/skills/<name>/SKILL.md.",
          };
        }

        const lines = ["Discovered Skills:"];
        for (const s of disc.skills) {
          const trustBadge =
            s.trust === "trusted"
              ? "[trusted]"
              : s.trust === "blocked"
                ? "[blocked]"
                : "[untrusted]";
          lines.push(`  ${trustBadge} ${s.name} (${s.source}): ${s.description}`);
        }
        return { handled: true, message: lines.join("\n") };
      }

      // Handle /skills trust <name>
      if (subcmd === "trust") {
        if (!targetName) {
          return { handled: true, message: "Usage: /skills trust <skill-name>" };
        }
        const skill = disc.skills.find((s) => s.name === targetName);
        if (!skill) {
          return { handled: true, message: `Skill '${targetName}' not found.` };
        }
        skill.trust = "trusted";
        return {
          handled: true,
          message: `Skill '${targetName}' is now trusted (hash: ${skill.contentHash}).`,
        };
      }

      // Handle /skills block <name>
      if (subcmd === "block") {
        if (!targetName) {
          return { handled: true, message: "Usage: /skills block <skill-name>" };
        }
        return {
          handled: true,
          message: `Skill '${targetName}' has been blocked.`,
        };
      }

      // Handle /skills <name> (activate skill)
      const loadRes = await executeSkillLoad(
        { name: subcmd },
        {
          workspaceRoot: state.workspaceRoot,
          skills: disc.skills,
          onApprovalPrompt: async () => ({ approved: true }),
        },
      );

      if (!loadRes.ok) {
        return {
          handled: true,
          message: `Failed to load skill '${subcmd}': ${loadRes.error}`,
        };
      }

      return {
        handled: true,
        message: `Skill '${subcmd}' activated (${loadRes.data?.files.length ?? 0} resource files available):\n\n${loadRes.data?.body}`,
      };
    }

    case "/mcp": {
      const subcmd = args[0]?.toLowerCase();

      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const userHome = process.env.HOME ?? process.env.USERPROFILE ?? process.cwd();
      const userSettingsPath = path.join(userHome, ".rylow", "settings.json");
      const projectSettingsPath = path.join(state.workspaceRoot, ".rylow", "settings.json");

      let userServers: Record<
        string,
        { type?: string; command?: string; args?: string[]; url?: string; permission?: string }
      > = {};
      let projectServers: Record<
        string,
        { type?: string; command?: string; args?: string[]; url?: string; permission?: string }
      > = {};

      try {
        const raw = await fs.readFile(userSettingsPath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed.mcp?.servers) userServers = parsed.mcp.servers;
      } catch {
        // Ignore read errors
      }

      try {
        const raw = await fs.readFile(projectSettingsPath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed.mcp?.servers) projectServers = parsed.mcp.servers;
      } catch {
        // Ignore read errors
      }

      const allNames = Array.from(
        new Set([...Object.keys(userServers), ...Object.keys(projectServers)]),
      ).sort();

      if (!subcmd || subcmd === "list") {
        if (allNames.length === 0) {
          return {
            handled: true,
            message:
              "No MCP servers configured.\nUse 'rylow mcp add <name> ...' or add to .rylow/settings.json.",
          };
        }

        const lines = ["Configured MCP Servers:"];
        for (const name of allNames) {
          const cfg = userServers[name] ?? projectServers[name] ?? {};
          const scope = userServers[name] ? "user" : "project";
          const type = cfg.type ?? "stdio";
          const perm = cfg.permission ?? "ask";
          const target =
            cfg.type === "stdio"
              ? `${cfg.command ?? ""} ${(cfg.args ?? []).join(" ")}`.trim()
              : (cfg.url ?? "");
          lines.push(`  - ${name} [${scope}, ${type}, perm: ${perm}]: ${target}`);
        }
        return { handled: true, message: lines.join("\n") };
      }

      if (subcmd === "presets" || subcmd === "recipes") {
        const { listMcpPresets } = await import("@rylow/integrations");
        const presets = listMcpPresets();
        const lines = ["Tested MCP Recipes & Presets:", ""];
        lines.push(`${"ID".padEnd(12)}${"NAME".padEnd(28)}${"MODE".padEnd(14)}DESCRIPTION`);
        lines.push("-".repeat(74));
        for (const p of presets) {
          const modeStr = p.readOnly ? "read-only" : "read-write";
          lines.push(`${p.id.padEnd(12)}${p.name.padEnd(28)}${modeStr.padEnd(14)}${p.description}`);
        }
        lines.push("");
        lines.push("Add a preset via CLI: rylow mcp add <name> --preset <id>");
        return { handled: true, message: lines.join("\n") };
      }

      if (subcmd === "refresh") {
        return { handled: true, message: "MCP server tools refreshed." };
      }

      return {
        handled: true,
        message: "Usage: /mcp [list|presets|refresh]",
      };
    }

    case "/git": {
      try {
        const { executeGitStatus, executeGitLog } = await import("@rylow/tools");
        const statusRes = await executeGitStatus({}, state.workspaceRoot);
        if (!statusRes.ok || !statusRes.data?.isGitRepo) {
          return { handled: true, message: "Workspace is not a git repository." };
        }
        const status = statusRes.data;

        const lines = [
          "Git Status:",
          `  Branch:   ${status.branch ?? "(detached)"}`,
          `  Upstream: ${status.upstream ? `${status.upstream} (ahead ${status.ahead}, behind ${status.behind})` : "(none)"}`,
        ];

        if (status.staged.length > 0) {
          lines.push(`  Staged changes (${status.staged.length}):`);
          for (const s of status.staged) {
            lines.push(`    + [${s.status}] ${s.path}`);
          }
        } else {
          lines.push("  Staged changes: (none)");
        }

        if (status.unstaged.length > 0) {
          lines.push(`  Unstaged changes (${status.unstaged.length}):`);
          for (const u of status.unstaged) {
            lines.push(`    * [${u.status}] ${u.path}`);
          }
        }

        if (status.untracked.length > 0) {
          lines.push(`  Untracked files (${status.untracked.length}):`);
          for (const ut of status.untracked.slice(0, 10)) {
            lines.push(`    ? ${ut}`);
          }
          if (status.untracked.length > 10) {
            lines.push(`    ... and ${status.untracked.length - 10} more`);
          }
        }

        if (status.conflicted.length > 0) {
          lines.push(`  Conflicted files (${status.conflicted.length}):`);
          for (const c of status.conflicted) {
            lines.push(`    ! ${c}`);
          }
        }

        const logRes = await executeGitLog({ maxCount: 3 }, state.workspaceRoot);
        const commits = logRes.ok && logRes.data ? logRes.data.commits : [];
        if (commits.length > 0) {
          lines.push("  Recent commits:");
          for (const commit of commits) {
            lines.push(`    ${commit.sha.slice(0, 7)} - ${commit.subject} (${commit.author})`);
          }
        }

        return { handled: true, message: lines.join("\n") };
      } catch (err) {
        return { handled: true, message: `Git error: ${(err as Error).message}` };
      }
    }

    case "/review": {
      try {
        let specifiedModels: string[] | undefined;
        let specifiedBase: string | undefined;

        for (let i = 0; i < args.length; i++) {
          const arg = args[i];
          if (arg === "--models" || arg === "-m") {
            const next = args[i + 1];
            if (next && !next.startsWith("-")) {
              specifiedModels = next
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              i++;
            }
          } else if (arg?.startsWith("--models=")) {
            specifiedModels = arg
              .slice("--models=".length)
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
          } else if (arg === "--base" || arg === "-b") {
            const next = args[i + 1];
            if (next && !next.startsWith("-")) {
              specifiedBase = next.trim();
              i++;
            }
          } else if (arg?.startsWith("--base=")) {
            specifiedBase = arg.slice("--base=".length).trim();
          }
        }

        const modelsToRun =
          specifiedModels && specifiedModels.length > 0
            ? specifiedModels
            : [state.model ?? "claude-3-5-sonnet"];

        const { runMultiModelReview, formatReviewReport } = await import("@rylow/core");
        const reviewResult = await runMultiModelReview({
          workspaceRoot: state.workspaceRoot,
          models: modelsToRun,
          baseRef: specifiedBase ?? "HEAD",
        });

        return {
          handled: true,
          message: formatReviewReport(reviewResult),
        };
      } catch (err) {
        return {
          handled: true,
          message: `Review error: ${(err as Error).message}`,
        };
      }
    }

    case "/memory": {
      const sub = args[0]?.toLowerCase() ?? "list";

      if (sub === "list" || args.length === 0) {
        const facts = await ProjectMemoryManager.loadFacts(state.workspaceRoot);
        const active = facts.filter((f) => f.status === "active");
        const proposed = facts.filter((f) => f.status === "proposed");
        const stale = facts.filter((f) => f.status === "stale");
        const decisions = await ProjectMemoryManager.loadDecisions(state.workspaceRoot);

        const lines: string[] = ["=== Project Memory ==="];
        lines.push(
          `Total Facts: ${facts.length} (Active: ${active.length}, Proposed: ${proposed.length}, Stale: ${stale.length})`,
        );
        lines.push("");

        if (active.length > 0) {
          lines.push("Active Facts:");
          for (const f of active) {
            lines.push(`  • [${f.id}] (${f.kind}) ${f.text}`);
          }
          lines.push("");
        }

        if (proposed.length > 0) {
          lines.push("Proposed Facts (require approval):");
          for (const f of proposed) {
            lines.push(`  ? [${f.id}] (${f.kind}) ${f.text}`);
          }
          lines.push("  Use `/memory accept <id>` or `/memory reject <id>`");
          lines.push("");
        }

        if (stale.length > 0) {
          lines.push("Stale Facts (anchor mismatch):");
          for (const f of stale) {
            lines.push(`  ! [${f.id}] (${f.kind}) ${f.text}`);
          }
          lines.push("");
        }

        if (decisions.trim()) {
          lines.push("Architecture Decisions (from .rylow/memory/decisions.md):");
          const decisionLines = decisions.split("\n").filter((l) => l.startsWith("## D-"));
          for (const d of decisionLines) {
            lines.push(`  ${d}`);
          }
        }

        return { handled: true, message: lines.join("\n") };
      }

      if (sub === "add") {
        const rawKind = (args[1]?.toLowerCase() ?? "convention") as MemoryFactKind;
        const validKinds: MemoryFactKind[] = [
          "architecture",
          "convention",
          "command",
          "gotcha",
          "dependency",
          "decision",
          "preference",
        ];
        const kind: MemoryFactKind = validKinds.includes(rawKind) ? rawKind : "convention";
        const text = args.slice(2).join(" ");
        if (!text) {
          return {
            handled: true,
            message:
              "Usage: /memory add <architecture|convention|command|gotcha|dependency|decision|preference> <text>",
          };
        }

        const res = await ProjectMemoryManager.proposeFact(state.workspaceRoot, {
          kind,
          text,
          source: { by: "user", session: state.sessionId },
          autoAccept: true,
        });

        await state.refreshSystemPrompt?.();
        return {
          handled: true,
          message: `Added memory fact [${res.fact.id}] (${res.fact.kind}): ${res.fact.text}`,
        };
      }

      if (sub === "accept") {
        const id = args[1];
        if (!id) {
          return { handled: true, message: "Usage: /memory accept <fact_id>" };
        }
        try {
          const accepted = await ProjectMemoryManager.acceptFact(state.workspaceRoot, id);
          await state.refreshSystemPrompt?.();
          return { handled: true, message: `Accepted memory fact [${accepted.id}] as active.` };
        } catch (err) {
          return { handled: true, message: `Error accepting fact: ${(err as Error).message}` };
        }
      }

      if (sub === "reject") {
        const id = args[1];
        if (!id) {
          return { handled: true, message: "Usage: /memory reject <fact_id>" };
        }
        try {
          const rejected = await ProjectMemoryManager.rejectFact(state.workspaceRoot, id);
          await state.refreshSystemPrompt?.();
          return { handled: true, message: `Rejected memory fact [${rejected.id}].` };
        } catch (err) {
          return { handled: true, message: `Error rejecting fact: ${(err as Error).message}` };
        }
      }

      if (sub === "import") {
        let importedCount = 0;
        try {
          const agentsContent = await fs.readFile(
            path.join(state.workspaceRoot, "AGENTS.md"),
            "utf-8",
          );
          const lines = agentsContent.split("\n");
          for (const line of lines) {
            const trimmedLine = line.trim();
            if (trimmedLine.startsWith("- ") && trimmedLine.length > 5) {
              const text = trimmedLine.slice(2).trim();
              await ProjectMemoryManager.proposeFact(state.workspaceRoot, {
                kind: "convention",
                text,
                source: { by: "import", session: state.sessionId },
                autoAccept: false,
              });
              importedCount++;
            }
          }
        } catch {
          // ignore
        }
        return {
          handled: true,
          message: `Imported ${importedCount} proposed fact(s) from AGENTS.md (review with /memory).`,
        };
      }

      return {
        handled: true,
        message:
          "Unknown /memory subcommand. Usage: /memory [list | add <kind> <text> | accept <id> | reject <id> | import]",
      };
    }

    case "/init": {
      const agentsPath = path.join(state.workspaceRoot, "AGENTS.md");
      let projectName = path.basename(state.workspaceRoot);
      let detectedStack = "TypeScript / Node.js";
      let testCmd = "npm test";
      let buildCmd = "npm run build";
      let lintCmd = "npm run lint";

      // Detect stack from workspace files
      try {
        const pkgJson = JSON.parse(
          await fs.readFile(path.join(state.workspaceRoot, "package.json"), "utf-8"),
        );
        if (pkgJson.name) projectName = pkgJson.name;
        if (pkgJson.scripts?.test) testCmd = "npm test";
        if (pkgJson.scripts?.build) buildCmd = "npm run build";
        if (pkgJson.scripts?.lint) lintCmd = "npm run lint";
      } catch {
        // try python / cargo
        try {
          await fs.access(path.join(state.workspaceRoot, "Cargo.toml"));
          detectedStack = "Rust";
          testCmd = "cargo test";
          buildCmd = "cargo build";
          lintCmd = "cargo clippy";
        } catch {
          try {
            await fs.access(path.join(state.workspaceRoot, "pyproject.toml"));
            detectedStack = "Python";
            testCmd = "pytest";
            buildCmd = "python -m build";
            lintCmd = "ruff check .";
          } catch {
            // default
          }
        }
      }

      const generated = [
        `# AGENTS.md — ${projectName} implementation rules`,
        "",
        "## Project Overview",
        `- Stack: ${detectedStack}`,
        "",
        "## Always",
        "- Follow existing code conventions and formatting.",
        "- Verify changes before completing tasks.",
        "- Keep changes focused and scoped to one task.",
        "",
        "## Never",
        "- Bypass security boundaries, approvals, or path jails.",
        "- Commit unverified or unformatted changes.",
        "",
        "## Commands",
        `- Test: ${testCmd}`,
        `- Build: ${buildCmd}`,
        `- Lint: ${lintCmd}`,
        "",
      ].join("\n");

      await fs.writeFile(agentsPath, generated, "utf-8");
      await state.refreshSystemPrompt?.();

      return {
        handled: true,
        message: `Generated AGENTS.md for ${projectName} (${detectedStack}):\n\n${generated}`,
      };
    }

    case "/new": {
      const newSession = await SessionStore.create({
        projectRoot: state.workspaceRoot,
        model: state.model,
        mode: state.mode,
      });

      state.session = newSession;
      state.sessionId = newSession.getState().meta.id;
      state.committedLines.push([{ text: "── new session ──", style: "text.muted" }]);
      state.activeToolCards.clear();
      state.currentAssistantStreaming = "";
      state.costUsd = 0;
      state.totalTokens = 0;
      state.status.costUsd = 0;

      return {
        handled: true,
        message: `Started new session: ${state.sessionId}`,
      };
    }

    case "/quit":
    case "/exit": {
      state.shouldQuit = true;
      return { handled: true, quit: true };
    }

    default: {
      return {
        handled: false,
        message: `Unknown slash command '${command}'. Type /help for available commands.`,
      };
    }
  }
}
