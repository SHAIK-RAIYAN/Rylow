import { describe, expect, it } from "vitest";
import { getMcpPreset, listMcpPresets, MCP_RECIPES } from "../src/mcp/presets.js";

describe("MCP Presets & Recipes (M5-T07)", () => {
  it("includes all 5 canonical recipes", () => {
    const presets = listMcpPresets();
    const ids = presets.map((p) => p.id);

    expect(ids).toContain("docker");
    expect(ids).toContain("postgres");
    expect(ids).toContain("redis");
    expect(ids).toContain("github");
    expect(ids).toContain("vercel");
  });

  it("retrieves preset case-insensitively with getMcpPreset", () => {
    const pg = getMcpPreset("POSTGRES");
    expect(pg).not.toBeNull();
    expect(pg?.id).toBe("postgres");
    expect(pg?.name).toContain("PostgreSQL");

    const nonExistent = getMcpPreset("unknown-tool");
    expect(nonExistent).toBeNull();
  });

  it("enforces strict read-only configurations on Docker recipe", () => {
    const docker = MCP_RECIPES.docker;
    expect(docker).toBeDefined();
    expect(docker.readOnly).toBe(true);
    expect(docker.config.type).toBe("stdio");
    expect(docker.config.args).toContain("--read-only");

    const tools = docker.config.tools;
    expect(tools?.allow).toContain("docker_ps");
    expect(tools?.allow).toContain("docker_logs");
    expect(tools?.deny).toContain("docker_rm");
    expect(tools?.deny).toContain("docker_kill");
  });

  it("enforces strict read-only and secret interpolation on Postgres recipe", () => {
    const pg = MCP_RECIPES.postgres;
    expect(pg).toBeDefined();
    expect(pg.readOnly).toBe(true);
    expect(pg.config.type).toBe("stdio");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: intentional interpolation pattern
    expect(pg.config.env?.DATABASE_URL).toBe("${secret:postgres-url}");

    const tools = pg.config.tools;
    expect(tools?.allow).toContain("read_query");
    expect(tools?.allow).toContain("list_tables");
    expect(tools?.deny).toContain("write_query");
    expect(tools?.deny).toContain("drop_*");
    expect(tools?.deny).toContain("truncate_*");
  });

  it("enforces strict read-only and secret interpolation on Redis recipe", () => {
    const redis = MCP_RECIPES.redis;
    expect(redis).toBeDefined();
    expect(redis.readOnly).toBe(true);
    expect(redis.config.type).toBe("stdio");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: intentional interpolation pattern
    expect(redis.config.env?.REDIS_URL).toBe("${secret:redis-url}");

    const tools = redis.config.tools;
    expect(tools?.allow).toContain("get");
    expect(tools?.allow).toContain("keys");
    expect(tools?.deny).toContain("flushall");
    expect(tools?.deny).toContain("del");
  });
});
