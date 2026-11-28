import process from "node:process";
import { rylowUserAgent } from "@rylow/protocol";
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
  VercelRawDeployment,
  VercelRawProject,
} from "./types.js";

export class VercelRestBackend implements VercelBackend {
  readonly name = "rest" as const;
  private readonly token: string | undefined;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: VercelOptions = {}) {
    const env = options.env ?? process.env;
    this.token = options.token || env.VERCEL_TOKEN;
    this.baseUrl = (options.baseUrl || "https://api.vercel.com").replace(/\/$/, "");
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async isAvailable(): Promise<boolean> {
    return Boolean(this.token && this.token.trim().length > 0);
  }

  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    if (!this.token) {
      throw new Error("AUTH_REQUIRED: VERCEL_TOKEN is required for Vercel REST API calls");
    }

    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const headers = new Headers(options.headers);
    headers.set("Authorization", `Bearer ${this.token}`);
    headers.set("Content-Type", "application/json");
    headers.set("User-Agent", rylowUserAgent());

    const res = await this.fetchFn(url, {
      ...options,
      headers,
    });

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(`Vercel API error ${res.status}: ${errorText}`);
    }

    return (await res.json()) as T;
  }

  async listProjects(input: VercelProjectsInput): Promise<Omit<VercelProjectsOutput, "content">> {
    const limit = input.limit ?? 20;
    const data = await this.request<{ projects?: VercelRawProject[] }>(
      `/v9/projects?limit=${limit}`,
    );

    const rawList = Array.isArray(data.projects) ? data.projects : [];
    const projects: VercelProject[] = rawList.map((p) => ({
      id: p.id,
      name: p.name,
      framework: p.framework ?? null,
      updatedAt: p.updatedAt,
    }));

    return {
      projects,
      total: projects.length,
    };
  }

  async listDeployments(
    input: VercelDeploymentsInput,
  ): Promise<Omit<VercelDeploymentsOutput, "content">> {
    const limit = input.limit ?? 20;
    let path = `/v6/deployments?limit=${limit}`;
    if (input.projectId) {
      path += `&projectId=${encodeURIComponent(input.projectId)}`;
    }

    const data = await this.request<{ deployments?: VercelRawDeployment[] }>(path);
    const rawList = Array.isArray(data.deployments) ? data.deployments : [];

    const deployments: VercelDeployment[] = rawList.map((d) => ({
      id: d.uid || d.id || "unknown",
      url: d.url.startsWith("http") ? d.url : `https://${d.url}`,
      name: d.name,
      state: d.state || d.readyState || d.status || "READY",
      createdAt: d.created || d.createdAt || Date.now(),
      target: d.target ?? null,
    }));

    return {
      deployments,
      total: deployments.length,
    };
  }

  async deploy(input: VercelDeployInput): Promise<Omit<VercelDeployOutput, "content">> {
    const target = input.prod ? "production" : "preview";
    const body = {
      name: "rylow-deploy",
      target,
    };

    const data = await this.request<VercelRawDeployment>("/v13/deployments", {
      method: "POST",
      body: JSON.stringify(body),
    });

    return {
      id: data.uid || data.id || "unknown",
      url: data.url.startsWith("http") ? data.url : `https://${data.url}`,
      name: data.name,
      state: data.state || data.readyState || "READY",
      target,
    };
  }
}
