// The docs, in reading order. One registry feeds the sidebar, prev/next links, the command
// palette, the sitemap and llms.txt. `sections` are each page's h2s; their ids come from
// slugify(), the same function the MDX h2 uses, so anchors and the table of contents agree.
export type DocPage = {
  slug: string;
  title: string;
  summary: string;
  group: "Start" | "Use" | "Go further" | "Reference";
  sections: { id: string; title: string }[];
};

export function slugify(text: string) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9s-]/g, "")
    .trim()
    .replace(/s+/g, "-");
}

const sec = (...titles: string[]) => titles.map((title) => ({ id: slugify(title), title }));

export const DOCS: DocPage[] = [
  {
    slug: "install",
    title: "Install",
    summary: "Install Rylow with npm, pnpm, yarn or bun, and run it in a project.",
    group: "Start",
    sections: sec("Requirements", "Install", "Run it", "Update and uninstall"),
  },
  {
    slug: "first-run",
    title: "First run",
    summary: "Pick a model, ask for a change and approve it.",
    group: "Start",
    sections: sec("Pick a model", "Ask", "Approve"),
  },
  {
    slug: "models",
    title: "Models",
    summary: "Free, local or your own key, and switching mid-chat.",
    group: "Use",
    sections: sec("Free models", "Local models", "Your own key", "Switch models", "OpenAI-compatible endpoints"),
  },
  {
    slug: "modes",
    title: "Modes and approvals",
    summary: "When Rylow asks first, and how to change it.",
    group: "Use",
    sections: sec("The five modes", "Approvals", "Risk in plain words"),
  },
  {
    slug: "commands",
    title: "Commands",
    summary: "Every slash command in one table.",
    group: "Use",
    sections: sec("Everyday", "Session", "Setup", "More"),
  },
  {
    slug: "keyboard",
    title: "Keyboard",
    summary: "The keys worth knowing.",
    group: "Use",
    sections: sec("In the prompt", "While Rylow works"),
  },
  {
    slug: "voice",
    title: "Voice input",
    summary: "Hold Space to talk. Free and local, or your own Deepgram key.",
    group: "Use",
    sections: sec("Set it up", "Talk", "Developer words", "Cloud option"),
  },
  {
    slug: "themes",
    title: "Themes",
    summary: "21 themes and how to make your own.",
    group: "Use",
    sections: sec("Pick a theme", "All themes", "Your own theme"),
  },
  {
    slug: "sessions",
    title: "Sessions and undo",
    summary: "Undo changes, resume chats and search back through one.",
    group: "Use",
    sections: sec("Undo", "Resume", "Recall", "Long chats"),
  },
  {
    slug: "sub-agents",
    title: "Sub-agents",
    summary: "Hand off parts of a task to agents in their own worktrees.",
    group: "Go further",
    sections: sec("How it works", "Watch them"),
  },
  {
    slug: "mcp",
    title: "MCP servers",
    summary: "Add tools from MCP servers.",
    group: "Go further",
    sections: sec("Add a server", "Trust and pins"),
  },
  {
    slug: "headless",
    title: "Scripts and CI",
    summary: "Run Rylow without the UI, with JSON events.",
    group: "Go further",
    sections: sec("rylow run", "JSON events", "In CI"),
  },
  {
    slug: "config",
    title: "Configuration",
    summary: "Settings files and the settings worth changing.",
    group: "Reference",
    sections: sec("Where settings live", "Common settings"),
  },
  {
    slug: "security",
    title: "Security",
    summary: "What Rylow can touch, what it asks about and what it never does.",
    group: "Reference",
    sections: sec("Your workspace", "Secrets", "Commands", "Privacy"),
  },
  {
    slug: "troubleshooting",
    title: "Troubleshooting",
    summary: "Fixes for the common problems.",
    group: "Reference",
    sections: sec("rylow doctor", "Common problems"),
  },
];

export const DOC_GROUPS = ["Start", "Use", "Go further", "Reference"] as const;

export function docHref(slug: string, section?: string) {
  return `/docs/${slug}/${section ? `#${section}` : ""}`;
}

export function docIndex(slug: string) {
  return DOCS.findIndex((d) => d.slug === slug);
}
