import { z } from "zod";

export const vercelProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  framework: z.string().nullable().optional(),
  updatedAt: z.number().optional(),
});
export type VercelProject = z.infer<typeof vercelProjectSchema>;

export const vercelProjectsInputSchema = z.object({
  limit: z.number().int().positive().max(100).optional().default(20),
});
export type VercelProjectsInput = z.infer<typeof vercelProjectsInputSchema>;

export const vercelProjectsOutputSchema = z.object({
  projects: z.array(vercelProjectSchema),
  total: z.number(),
  content: z.string(),
});
export type VercelProjectsOutput = z.infer<typeof vercelProjectsOutputSchema>;

export const vercelDeploymentSchema = z.object({
  id: z.string(),
  url: z.string(),
  name: z.string(),
  state: z.string(),
  createdAt: z.number(),
  target: z.string().nullable().optional(),
});
export type VercelDeployment = z.infer<typeof vercelDeploymentSchema>;

export const vercelDeploymentsInputSchema = z.object({
  projectId: z.string().optional().describe("Optional project name or ID to filter deployments"),
  limit: z.number().int().positive().max(100).optional().default(20),
});
export type VercelDeploymentsInput = z.infer<typeof vercelDeploymentsInputSchema>;

export const vercelDeploymentsOutputSchema = z.object({
  deployments: z.array(vercelDeploymentSchema),
  total: z.number(),
  content: z.string(),
});
export type VercelDeploymentsOutput = z.infer<typeof vercelDeploymentsOutputSchema>;

export const vercelDeployInputSchema = z.object({
  path: z.string().optional().describe("Directory to deploy (defaults to current directory)"),
  prod: z
    .boolean()
    .optional()
    .default(false)
    .describe("Whether to deploy to production environment"),
  prebuilt: z.boolean().optional().default(false).describe("Whether to deploy prebuilt artifacts"),
});
export type VercelDeployInput = z.infer<typeof vercelDeployInputSchema>;

export const vercelDeployOutputSchema = z.object({
  id: z.string(),
  url: z.string(),
  name: z.string(),
  state: z.string(),
  target: z.string().nullable().optional(),
  content: z.string(),
});
export type VercelDeployOutput = z.infer<typeof vercelDeployOutputSchema>;

export interface VercelBackend {
  readonly name: "vercel-cli" | "rest";
  isAvailable(): Promise<boolean>;
  listProjects(input: VercelProjectsInput): Promise<Omit<VercelProjectsOutput, "content">>;
  listDeployments(input: VercelDeploymentsInput): Promise<Omit<VercelDeploymentsOutput, "content">>;
  deploy(input: VercelDeployInput): Promise<Omit<VercelDeployOutput, "content">>;
}

export interface VercelOptions {
  token?: string | undefined;
  baseUrl?: string | undefined;
  vercelPath?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  fetchFn?: typeof fetch | undefined;
  execFn?: (
    file: string,
    args: string[],
  ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
}

export interface VercelRawProject {
  id: string;
  name: string;
  framework?: string | null;
  updatedAt?: number;
}

export interface VercelRawDeployment {
  uid?: string;
  id?: string;
  url: string;
  name: string;
  state?: string;
  readyState?: string;
  status?: string;
  created?: number;
  createdAt?: number;
  target?: string | null;
}
