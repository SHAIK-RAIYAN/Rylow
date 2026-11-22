import type { McpServerConfig } from "./types.js";

export interface McpPresetDefinition {
  id: string;
  name: string;
  description: string;
  readOnly: boolean;
  config: McpServerConfig;
}

/**
 * Tested, vetted MCP server recipes and configurations.
 * Normative reference: docs/blueprint/integrations/MCP.md §3 & MCP_RECIPES.md
 */
export const MCP_RECIPES: Record<string, McpPresetDefinition> = {
  docker: {
    id: "docker",
    name: "Docker (Read-Only)",
    description:
      "Inspect local Docker containers, images, and logs without container modification rights.",
    readOnly: true,
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-docker", "--read-only"],
      permission: "ask",
      tools: {
        allow: ["docker_ps", "docker_logs", "docker_inspect", "docker_images", "list_*", "get_*"],
        deny: [
          "docker_rm",
          "docker_stop",
          "docker_kill",
          "docker_exec",
          "docker_build",
          "delete_*",
        ],
      },
      exposure: "lazy",
    },
  },

  postgres: {
    id: "postgres",
    name: "PostgreSQL (Read-Only)",
    description:
      "Inspect PostgreSQL database schema and execute read-only queries with credentials in OS keychain.",
    readOnly: true,
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-postgres", "--read-only"],
      env: {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: variable interpolation pattern
        DATABASE_URL: "${secret:postgres-url}",
      },
      permission: "ask",
      tools: {
        allow: ["read_query", "list_tables", "describe_table", "get_*", "select_*"],
        deny: [
          "write_query",
          "execute_mutation",
          "drop_*",
          "truncate_*",
          "delete_*",
          "insert_*",
          "update_*",
        ],
      },
      exposure: "lazy",
    },
  },

  redis: {
    id: "redis",
    name: "Redis (Read-Only)",
    description:
      "Inspect Redis cache keys, hashes, sets, and server info in strict read-only mode.",
    readOnly: true,
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-redis", "--read-only"],
      env: {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: variable interpolation pattern
        REDIS_URL: "${secret:redis-url}",
      },
      permission: "ask",
      tools: {
        allow: ["get", "keys", "hgetall", "smembers", "zrange", "info", "read_*"],
        deny: ["set", "del", "flushall", "flushdb", "hset", "zadd", "sadd", "delete_*"],
      },
      exposure: "lazy",
    },
  },

  github: {
    id: "github",
    name: "GitHub Copilot / Official MCP",
    description:
      "Connect to GitHub MCP for pull requests, issues, discussions, and repository search.",
    readOnly: false,
    config: {
      type: "http",
      url: "https://api.githubcopilot.com/mcp/",
      auth: {
        type: "bearer",
        tokenEnv: "GITHUB_TOKEN",
      },
      permission: "ask",
      tools: {
        allow: ["get_*", "list_*", "search_*", "view_*", "create_pull_request"],
        deny: ["delete_*", "destroy_*"],
      },
      exposure: "lazy",
    },
  },

  vercel: {
    id: "vercel",
    name: "Vercel MCP",
    description: "Manage Vercel deployments, projects, and domains via remote Streamable HTTP MCP.",
    readOnly: false,
    config: {
      type: "http",
      url: "https://api.vercel.com/mcp",
      auth: {
        type: "bearer",
        tokenEnv: "VERCEL_TOKEN",
      },
      permission: "ask",
      exposure: "lazy",
    },
  },
};

/**
 * Returns preset definition by id or name if found.
 */
export function getMcpPreset(name: string): McpPresetDefinition | null {
  const lower = name.toLowerCase().trim();
  return MCP_RECIPES[lower] ?? null;
}

/**
 * Lists all available MCP presets.
 */
export function listMcpPresets(): McpPresetDefinition[] {
  return Object.values(MCP_RECIPES);
}
