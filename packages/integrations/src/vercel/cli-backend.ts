import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { currentSignal } from "../abort-context.js";
import type {
  VercelBackend,
  VercelDeployInput,
  VercelDeployment,
  VercelDeploymentsInput,
  VercelDeploymentsOutput,
  VercelDeployOutput,
  VercelOptions,
  VercelProject,
  VercelProjectsInput,
  VercelProjectsOutput,
} from "./types.js";

const execFileAsync = promisify(execFile);

export class VercelCliBackend implements VercelBackend {
  readonly name = "vercel-cli" as const;
  private readonly vercelPath: string;
  private readonly execFn: (
    file: string,
    args: string[],
  ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

  constructor(options: VercelOptions = {}) {
    this.vercelPath = options.vercelPath ?? "vercel";
    this.execFn =
      options.execFn ??
      (async (file: string, args: string[]) => {
        try {
          const res = await execFileAsync(file, args, {
            signal: currentSignal(),
            encoding: "utf8",
            timeout: 120_000,
            maxBuffer: 64 * 1024 * 1024,
            windowsHide: true,
          });
          return { stdout: res.stdout, stderr: res.stderr, exitCode: 0 };
        } catch (err: unknown) {
          const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };
          return {
            stdout: e.stdout ?? "",
            stderr: e.stderr ?? e.message ?? String(err),
            exitCode: typeof e.code === "number" ? e.code : 1,
          };
        }
      });
  }

  async isAvailable(): Promise<boolean> {
    try {
      const res = await this.execFn(this.vercelPath, ["--version"]);
      return res.exitCode === 0;
    } catch {
      return false;
    }
  }

  async listProjects(_input: VercelProjectsInput): Promise<Omit<VercelProjectsOutput, "content">> {
    const res = await this.execFn(this.vercelPath, ["project", "ls"]);
    if (res.exitCode !== 0) {
      throw new Error(`vercel project ls failed: ${res.stderr || res.stdout}`);
    }

    const projects: VercelProject[] = [];
    const lines = res.stdout.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("Project") || trimmed.startsWith("-")) continue;
      const parts = trimmed.split(/\s+/);
      if (parts[0]) {
        projects.push({
          id: parts[0],
          name: parts[0],
          framework: parts[1] ?? null,
          updatedAt: Date.now(),
        });
      }
    }

    return {
      projects,
      total: projects.length,
    };
  }

  async listDeployments(
    input: VercelDeploymentsInput,
  ): Promise<Omit<VercelDeploymentsOutput, "content">> {
    const args = ["ls"];
    if (input.projectId) {
      args.push(input.projectId);
    }

    const res = await this.execFn(this.vercelPath, args);
    if (res.exitCode !== 0) {
      throw new Error(`vercel ls failed: ${res.stderr || res.stdout}`);
    }

    const deployments: VercelDeployment[] = [];
    const lines = res.stdout.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (
        !trimmed ||
        trimmed.startsWith("Age") ||
        trimmed.startsWith("Project") ||
        trimmed.startsWith("-")
      ) {
        continue;
      }
      const parts = trimmed.split(/\s+/);
      if (parts.length >= 2) {
        const urlCandidate =
          parts.find((p) => p.includes("vercel.app") || p.startsWith("https://")) ?? parts[0] ?? "";
        deployments.push({
          id: parts[0] ?? "unknown",
          url: urlCandidate.startsWith("http") ? urlCandidate : `https://${urlCandidate}`,
          name: input.projectId ?? "project",
          state: "READY",
          createdAt: Date.now(),
          target: "preview",
        });
      }
    }

    return {
      deployments,
      total: deployments.length,
    };
  }

  async deploy(input: VercelDeployInput): Promise<Omit<VercelDeployOutput, "content">> {
    const args = ["deploy"];
    if (input.prod) {
      args.push("--prod");
    }
    if (input.prebuilt) {
      args.push("--prebuilt");
    }
    // Force non-interactive deploy
    args.push("--yes");
    if (input.path) {
      // A path that looks like a flag could change what the CLI does.
      if (input.path.startsWith("-")) {
        throw new Error("vercel_deploy: path must not start with '-'.");
      }
      args.push("--", input.path);
    }

    const res = await this.execFn(this.vercelPath, args);
    if (res.exitCode !== 0) {
      throw new Error(`vercel deploy failed: ${res.stderr || res.stdout}`);
    }

    const out = res.stdout.trim();
    // vercel deploy prints the deployment URL at the end
    const lines = out
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const lastLine = lines[lines.length - 1] ?? "";
    const urlMatch = lastLine.match(/https:\/\/[^\s]+/);
    const deployUrl = urlMatch ? urlMatch[0] : lastLine;

    return {
      id: deployUrl,
      url: deployUrl,
      name: "vercel-deployment",
      state: "READY",
      target: input.prod ? "production" : "preview",
    };
  }
}
