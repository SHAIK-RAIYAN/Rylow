// Facts the whole site reads. Every product claim here comes from the Rylow repository
// (README, guide/, IMPLEMENTATION_STATUS.md); nothing marked unverified in KNOWN_ISSUES.md.

export const site = {
  name: "Rylow",
  url: (process.env.NEXT_PUBLIC_SITE_URL ?? "https://shaik-raiyan.github.io/Rylow").replace(/\/$/, ""),
  basePath: process.env.NEXT_PUBLIC_BASE_PATH ?? "",
  description:
    "Rylow is an open-source AI coding agent for your terminal. Use any model: free, local or your own key. It asks before anything risky, and /undo puts your files back.",
  shortDescription: "The AI coding agent for your terminal. Any model: free, local, or your own key.",
  repo: "https://github.com/SHAIK-RAIYAN/Rylow",
  repoSlug: "SHAIK-RAIYAN/Rylow",
  npm: "https://www.npmjs.com/package/@rylow-ai/cli",
  pkg: "@rylow-ai/cli",
  license: "AGPL-3.0",
  author: "Shaik Raiyan",
  node: "22.19",
  // Fallback for the live download count, refreshed at build time by scripts/stats.mjs.
  weeklyDownloadsFallback: 50,
} as const;

export type InstallId = "npm" | "pnpm" | "yarn" | "bun" | "npx";

export const installCommands: { id: InstallId; label: string; command: string }[] = [
  { id: "npm", label: "npm", command: "npm install -g @rylow-ai/cli" },
  { id: "pnpm", label: "pnpm", command: "pnpm add -g @rylow-ai/cli" },
  { id: "yarn", label: "yarn", command: "yarn global add @rylow-ai/cli" },
  { id: "bun", label: "bun", command: "bun add -g @rylow-ai/cli" },
  { id: "npx", label: "npx", command: "npx @rylow-ai/cli" },
];

/** Prefixes an absolute public path with the base path (static export on a sub-path). */
export function asset(path: string): string {
  return `${site.basePath}${path}`;
}
