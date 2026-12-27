import {
  userSettingsPath as rylowUserSettingsPath,
  settingsWriteNote,
  updateUserSettings,
} from "../../runtime/settings-io.js";
import type { CommandContext, SlashCommandResult } from "./shared.js";

/** Slash commands of the "mcp" group. Returns undefined when the command is not in this group. */
export async function handleMcpCommand(
  ctx: CommandContext,
): Promise<SlashCommandResult | undefined> {
  const { command, args, state } = ctx;
  switch (command) {
    case "/mcp": {
      const subcmd = args[0]?.toLowerCase();

      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      // Same file the runtime reads and updateUserSettings writes (RYLOW_HOME aware).
      const userSettingsPath = rylowUserSettingsPath();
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

      if (state.mcp && (!subcmd || subcmd === "list" || subcmd === "status")) {
        const statuses = state.mcp.status();
        if (statuses.length > 0) {
          const lines = ["MCP Servers:"];
          for (const st of statuses) {
            const detail =
              st.state === "connected"
                ? `connected, ${st.tools} tool${st.tools === 1 ? "" : "s"}`
                : st.state === "unapproved"
                  ? `not approved (run /mcp approve ${st.name})`
                  : st.state === "disabled"
                    ? `disabled${st.error ? ` (${st.error})` : ""}`
                    : `failed: ${st.error ?? "unknown error"}`;
            lines.push(`  - ${st.name} [${st.scope}, ${st.type}]: ${detail}`);
          }
          const blocked = state.mcp.blockedTools();
          if (blocked.length > 0) {
            lines.push(
              `Changed tools are off: ${blocked.map((b) => `${b.server}/${b.tool}`).join(", ")}. Run /mcp approve-changes to turn them on.`,
            );
          }
          return { handled: true, message: lines.join("\n") };
        }
      }

      if (!subcmd || subcmd === "list") {
        if (allNames.length === 0) {
          return {
            handled: true,
            message:
              "No tool servers connected yet.\nType /mcp add to pick one, or run 'rylow mcp add <name> ...' in a terminal.",
          };
        }

        const lines = ["Configured tool servers:"];
        for (const name of allNames) {
          const cfg = userServers[name] ?? projectServers[name] ?? {};
          const scope = userServers[name] ? "user" : "project";
          const type = cfg.type ?? "stdio";
          const perm = cfg.permission ?? "ask";
          const target =
            type === "stdio"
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
        lines.push(
          "Add one with /mcp add <name> --preset <id> (or run: rylow mcp add <name> --preset <id>)",
        );
        return { handled: true, message: lines.join("\n") };
      }

      if (subcmd === "add") {
        const { getMcpPreset, listMcpPresets } = await import("@rylow/integrations");
        let presetId: string | undefined;
        let name = args[1] && !args[1].startsWith("--") ? args[1] : undefined;
        const flagAt = args.indexOf("--preset");
        if (flagAt !== -1) presetId = args[flagAt + 1];
        if (!presetId && state.openSelector) {
          const picked = await state.openSelector(
            "Add MCP server from a tested preset",
            listMcpPresets().map((p) => ({
              id: p.id,
              label: p.name,
              badge: p.readOnly ? "read-only" : "read-write",
              description: p.description,
            })),
          );
          if (!picked?.id) return { handled: true };
          presetId = picked.id;
        }
        if (!presetId) {
          return {
            handled: true,
            message:
              "Usage: /mcp add [name] --preset <id>  (see /mcp presets), or run /mcp add to pick one.",
          };
        }
        const preset = getMcpPreset(presetId);
        if (!preset) {
          return {
            handled: true,
            message: `Unknown MCP preset '${presetId}'. Available: ${listMcpPresets()
              .map((p) => p.id)
              .join(", ")}`,
          };
        }
        if (!name && state.openTextInput) {
          const typed = await state.openTextInput("Server name", { placeholder: preset.id });
          if (typed === null) return { handled: true };
          name = typed.trim() || undefined;
        }
        name ??= preset.id;
        if (!/^[A-Za-z0-9_-]+$/.test(name)) {
          return {
            handled: true,
            message: `'${name}' is not a valid server name (letters, digits, - and _).`,
          };
        }
        const saved = await updateUserSettings({
          mcp: { servers: { [name]: { ...preset.config } } },
        });
        let started = "";
        if (state.mcp) {
          await state.mcp.refresh();
          const st = state.mcp.status().find((x) => x.name === name);
          started = st ? ` Status: ${st.state}${st.error ? ` (${st.error})` : ""}.` : "";
        }
        return {
          handled: true,
          message: `Added MCP server '${name}' (${preset.name}) to user settings.${started}${settingsWriteNote(saved)}`,
        };
      }

      if (subcmd === "refresh") {
        if (!state.mcp) {
          return { handled: true, message: "MCP is not available in this session." };
        }
        await state.mcp.refresh();
        const statuses = state.mcp.status();
        const connected = statuses.filter((st) => st.state === "connected");
        const toolCount = connected.reduce((n, st) => n + st.tools, 0);
        const failed = statuses.filter((st) => st.state === "failed");
        const failNote =
          failed.length > 0
            ? ` Failed: ${failed.map((f) => `${f.name} (${f.error})`).join("; ")}`
            : "";
        return {
          handled: true,
          message: `MCP refreshed: ${connected.length}/${statuses.length} server(s) connected, ${toolCount} tool(s).${failNote}`,
        };
      }

      if (subcmd === "approve") {
        const target = args[1];
        if (!state.mcp || !target) {
          return { handled: true, message: "Usage: /mcp approve <server>" };
        }
        const res = await state.mcp.approve(target);
        return { handled: true, message: res.message };
      }

      if (subcmd === "approve-changes") {
        if (!state.mcp) return { handled: true, message: "No tool servers are running." };
        return { handled: true, message: await state.mcp.approveChanges(args[1]) };
      }

      if (subcmd === "prompts") {
        if (!state.mcp) return { handled: true, message: "No tool servers are running." };
        const list = await state.mcp.prompts(args[1]);
        if (list.length === 0) return { handled: true, message: "No prompts offered." };
        return {
          handled: true,
          message: list
            .map((p) => `  - ${p.server}: ${p.name}${p.description ? ` - ${p.description}` : ""}`)
            .join("\n"),
        };
      }

      return {
        handled: true,
        message:
          "Usage: /mcp [list|presets|add|refresh|approve <server>|approve-changes [server]|prompts [server]]",
      };
    }

    default:
      return undefined;
  }
}
