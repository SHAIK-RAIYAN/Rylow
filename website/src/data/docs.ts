// The docs, in reading order. One registry feeds the sidebar, prev/next links, the command
// palette, the sitemap and llms.txt. `sections` are the h2 anchors on each page.
export type DocPage = {
  slug: string;
  title: string;
  summary: string;
  group: "Start" | "Use" | "Go further" | "Reference";
  sections: { id: string; title: string }[];
};

export const DOCS: DocPage[] = [
  {
    slug: "install",
    title: "Install",
    summary: "Install Rylow with npm, pnpm, yarn or bun, and run it in a project.",
    group: "Start",
    sections: [
      { id: "requirements", title: "Requirements" },
      { id: "install", title: "Install" },
      { id: "run", title: "Run it" },
      { id: "update", title: "Update and uninstall" },
    ],
  },
  {
    slug: "first-run",
    title: "First run",
    summary: "Pick a model, ask for a change and approve it.",
    group: "Start",
    sections: [
      { id: "pick-a-model", title: "Pick a model" },
      { id: "ask", title: "Ask" },
      { id: "approve", title: "Approve" },
    ],
  },
  {
    slug: "models",
    title: "Models",
    summary: "Free, local or your own key, and switching mid-chat.",
    group: "Use",
    sections: [
      { id: "free", title: "Free models" },
      { id: "local", title: "Local models" },
      { id: "your-key", title: "Your own key" },
      { id: "switch", title: "Switch models" },
      { id: "compatible", title: "OpenAI-compatible endpoints" },
    ],
  },
  {
    slug: "modes",
    title: "Modes and approvals",
    summary: "When Rylow asks first, and how to change it.",
    group: "Use",
    sections: [
      { id: "modes", title: "The five modes" },
      { id: "approvals", title: "Approvals" },
      { id: "risk", title: "Risk in plain words" },
    ],
  },
  {
    slug: "commands",
    title: "Commands",
    summary: "Every slash command in one table.",
    group: "Use",
    sections: [
      { id: "everyday", title: "Everyday" },
      { id: "session", title: "Session" },
      { id: "setup", title: "Setup" },
      { id: "more", title: "More" },
    ],
  },
  {
    slug: "keyboard",
    title: "Keyboard",
    summary: "The keys worth knowing.",
    group: "Use",
    sections: [
      { id: "prompt", title: "In the prompt" },
      { id: "while-working", title: "While Rylow works" },
    ],
  },
  {
    slug: "voice",
    title: "Voice input",
    summary: "Hold Space to talk. Free and local, or your own Deepgram key.",
    group: "Use",
    sections: [
      { id: "set-up", title: "Set it up" },
      { id: "talk", title: "Talk" },
      { id: "vocabulary", title: "Developer words" },
      { id: "cloud", title: "Cloud option" },
    ],
  },
  {
    slug: "themes",
    title: "Themes",
    summary: "21 themes and how to make your own.",
    group: "Use",
    sections: [
      { id: "pick", title: "Pick a theme" },
      { id: "list", title: "All themes" },
      { id: "custom", title: "Your own theme" },
    ],
  },
  {
    slug: "sessions",
    title: "Sessions and undo",
    summary: "Undo changes, resume chats and search back through one.",
    group: "Use",
    sections: [
      { id: "undo", title: "Undo" },
      { id: "resume", title: "Resume" },
      { id: "recall", title: "Recall" },
      { id: "compact", title: "Long chats" },
    ],
  },
  {
    slug: "sub-agents",
    title: "Sub-agents",
    summary: "Hand off parts of a task to agents in their own worktrees.",
    group: "Go further",
    sections: [
      { id: "how", title: "How it works" },
      { id: "watch", title: "Watch them" },
    ],
  },
  {
    slug: "mcp",
    title: "MCP servers",
    summary: "Add tools from MCP servers.",
    group: "Go further",
    sections: [
      { id: "add", title: "Add a server" },
      { id: "trust", title: "Trust and pins" },
    ],
  },
  {
    slug: "headless",
    title: "Scripts and CI",
    summary: "Run Rylow without the UI, with JSON events.",
    group: "Go further",
    sections: [
      { id: "run", title: "rylow run" },
      { id: "json", title: "JSON events" },
      { id: "ci", title: "In CI" },
    ],
  },
  {
    slug: "config",
    title: "Configuration",
    summary: "Settings files and the settings worth changing.",
    group: "Reference",
    sections: [
      { id: "files", title: "Where settings live" },
      { id: "common", title: "Common settings" },
    ],
  },
  {
    slug: "security",
    title: "Security",
    summary: "What Rylow can touch, what it asks about and what it never does.",
    group: "Reference",
    sections: [
      { id: "workspace", title: "Your workspace" },
      { id: "secrets", title: "Secrets" },
      { id: "commands", title: "Commands" },
      { id: "privacy", title: "Privacy" },
    ],
  },
  {
    slug: "troubleshooting",
    title: "Troubleshooting",
    summary: "Fixes for the common problems.",
    group: "Reference",
    sections: [
      { id: "doctor", title: "rylow doctor" },
      { id: "common", title: "Common problems" },
    ],
  },
];

export const DOC_GROUPS = ["Start", "Use", "Go further", "Reference"] as const;

export function docHref(slug: string, section?: string) {
  return `/docs/${slug}/${section ? `#${section}` : ""}`;
}
