import { describe, expect, it, vi } from "vitest";
import {
  createVercelTools,
  resolveVercelBackend,
  VercelCliBackend,
  VercelRestBackend,
  wrapVercelOutput,
} from "../src/vercel/index.js";

describe("Vercel Backend Resolution", () => {
  it("returns null when vercel CLI is absent and no VERCEL_TOKEN is set", async () => {
    const mockExec = vi.fn().mockRejectedValue(new Error("Command not found"));
    const backend = await resolveVercelBackend({
      execFn: mockExec,
      token: "",
      env: {},
    });
    expect(backend).toBeNull();
  });

  it("selects VercelCliBackend when vercel --version succeeds", async () => {
    const mockExec = vi.fn().mockResolvedValue({
      stdout: "Vercel CLI 37.1.0",
      stderr: "",
      exitCode: 0,
    });

    const backend = await resolveVercelBackend({
      execFn: mockExec,
      token: "some-token",
      env: {},
    });

    expect(backend).not.toBeNull();
    expect(backend?.name).toBe("vercel-cli");
  });

  it("falls back to VercelRestBackend when CLI is absent but VERCEL_TOKEN is provided", async () => {
    const mockExec = vi.fn().mockRejectedValue(new Error("Command not found"));
    const backend = await resolveVercelBackend({
      execFn: mockExec,
      token: "vcp_mockSecretToken12345",
      env: {},
    });

    expect(backend).not.toBeNull();
    expect(backend?.name).toBe("rest");
  });
});

describe("VercelCliBackend", () => {
  it("lists projects via CLI", async () => {
    const mockExec = vi.fn().mockResolvedValue({
      stdout: `Project Name   Framework   Updated\nmy-web-app     Next.js     2d ago\napi-service    Node.js     5d ago\n`,
      stderr: "",
      exitCode: 0,
    });

    const backend = new VercelCliBackend({ execFn: mockExec });
    const result = await backend.listProjects({});

    expect(result.total).toBe(2);
    expect(result.projects[0]?.name).toBe("my-web-app");
    expect(result.projects[0]?.framework).toBe("Next.js");
  });

  it("lists deployments via CLI", async () => {
    const mockExec = vi.fn().mockResolvedValue({
      stdout: `Age    Deployment                        Status    Duration  Username\n10m    https://my-app-abc.vercel.app     READY     45s       testuser\n`,
      stderr: "",
      exitCode: 0,
    });

    const backend = new VercelCliBackend({ execFn: mockExec });
    const result = await backend.listDeployments({ projectId: "my-app" });

    expect(result.total).toBe(1);
    expect(result.deployments[0]?.url).toBe("https://my-app-abc.vercel.app");
    expect(result.deployments[0]?.state).toBe("READY");
  });

  it("deploys project via CLI (R3)", async () => {
    const mockExec = vi.fn().mockResolvedValue({
      stdout: `Inspect: https://vercel.com/team/project/123\nProduction: https://my-app.vercel.app\n`,
      stderr: "",
      exitCode: 0,
    });

    const backend = new VercelCliBackend({ execFn: mockExec });
    const deploy = await backend.deploy({ prod: true });

    expect(deploy.url).toBe("https://my-app.vercel.app");
    expect(deploy.target).toBe("production");
    expect(mockExec).toHaveBeenCalledWith("vercel", ["deploy", "--prod", "--yes"]);
  });
});

describe("VercelRestBackend", () => {
  it("fetches projects and deployments via REST", async () => {
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/v9/projects")) {
        return new Response(
          JSON.stringify({
            projects: [
              { id: "prj_1", name: "my-site", framework: "nextjs", updatedAt: 1700000000 },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/v6/deployments")) {
        return new Response(
          JSON.stringify({
            deployments: [
              {
                uid: "dpl_1",
                url: "my-site-xyz.vercel.app",
                name: "my-site",
                state: "READY",
                created: 1700000500,
                target: "production",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    });

    const backend = new VercelRestBackend({
      token: "secret-vercel-token",
      fetchFn: mockFetch,
    });

    const projects = await backend.listProjects({ limit: 10 });
    expect(projects.total).toBe(1);
    expect(projects.projects[0]?.name).toBe("my-site");

    const deployments = await backend.listDeployments({ limit: 10 });
    expect(deployments.total).toBe(1);
    expect(deployments.deployments[0]?.url).toBe("https://my-site-xyz.vercel.app");
  });
});

describe("Vercel Tool Contracts & Risk", () => {
  it("creates tools with normative risk levels and untrusted wrapper", () => {
    const dummyBackend = new VercelCliBackend({ execFn: vi.fn() });
    const tools = createVercelTools(dummyBackend);

    expect(tools.vercel_projects.contract.risk).toBe("R2");
    expect(tools.vercel_projects.contract.concurrencySafe).toBe(true);

    expect(tools.vercel_deployments.contract.risk).toBe("R2");
    expect(tools.vercel_deployments.contract.concurrencySafe).toBe(true);

    expect(tools.vercel_deploy.contract.risk).toBe("R3");
    expect(tools.vercel_deploy.contract.concurrencySafe).toBe(false);

    const wrapped = wrapVercelOutput("deploy", {
      url: "https://my-app.vercel.app",
      token: "sk-ant-api03-abcdef123456789012345678901234567890",
    });

    expect(wrapped).toContain('<untrusted source="vercel:deploy">');
    expect(wrapped).not.toContain("sk-ant-api03");
    expect(wrapped).toContain("[REDACTED:ANTHROPIC_KEY]");
  });
});
