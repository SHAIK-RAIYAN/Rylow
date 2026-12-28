// Rylow's slash commands, from guide/USAGE.md in the Rylow repository (words kept close to it).
// Shared by the docs Commands page and the command palette.
export type Command = { cmd: string; args?: string; what: string; alias?: string };

export const COMMAND_GROUPS: { id: string; title: string; commands: Command[] }[] = [
  {
    id: "everyday",
    title: "Everyday",
    commands: [
      { cmd: "/help", args: "[topic]", what: "Show help and keyboard shortcuts" },
      { cmd: "/model", args: "[id]", what: "Choose the AI model" },
      { cmd: "/mode", args: "[mode]", what: "Choose when Rylow asks before acting" },
      { cmd: "/undo", args: "[list]", what: "Restore files changed by Rylow" },
      { cmd: "/diff", what: "Show your uncommitted changes" },
      { cmd: "/theme", args: "[name]", what: "Change colors: 21 themes, dark and light" },
      { cmd: "/voice", args: "[subcmd]", what: "Talk instead of typing" },
      { cmd: "/settings", args: "[search]", what: "Change settings" },
    ],
  },
  {
    id: "session",
    title: "Session",
    commands: [
      { cmd: "/new", what: "Start a new chat", alias: "/clear" },
      { cmd: "/resume", args: "[id]", what: "Continue an earlier chat" },
      { cmd: "/sessions", what: "List recent chats in this folder" },
      { cmd: "/recall", args: "<query>", what: "Search earlier parts of this chat" },
      { cmd: "/compact", args: "[focus]", what: "Shorten the chat to free up space" },
      { cmd: "/export", args: "[file]", what: "Save this chat as a Markdown file" },
      { cmd: "/copy", what: "Copy the last answer" },
      { cmd: "/status", what: "Show model, mode, folder and context use" },
      { cmd: "/context", what: "Show how full the context is" },
      { cmd: "/cost", what: "Show what this chat has cost" },
      { cmd: "/tasks", what: "Show the current plan and changed files", alias: "/todo" },
    ],
  },
  {
    id: "setup",
    title: "Setup",
    commands: [
      { cmd: "/connect", args: "[provider]", what: "Connect a provider: free, key or local", alias: "/login" },
      { cmd: "/logout", args: "[provider]", what: "Remove a saved API key" },
      { cmd: "/platform", what: "Choose a provider and its model", alias: "/provider" },
      { cmd: "/effort", args: "[level]", what: "Set how hard the model thinks" },
      { cmd: "/setup", what: "Run the first-time setup again" },
      { cmd: "/init", what: "Create an AGENTS.md for this project" },
    ],
  },
  {
    id: "more",
    title: "More",
    commands: [
      { cmd: "/memory", args: "[subcmd]", what: "View or edit what Rylow remembers" },
      { cmd: "/agents", args: "[cancel <id>]", what: "Show helper agents, or stop one" },
      { cmd: "/git", what: "Show branch, changes and recent commits" },
      { cmd: "/review", args: "[flags]", what: "Have AI models review your changes" },
      { cmd: "/skills", args: "[subcmd]", what: "List, load or block skills" },
      { cmd: "/mcp", args: "[subcmd]", what: "Manage connected tool servers" },
      { cmd: "/quit", what: "Exit Rylow", alias: "/exit" },
    ],
  },
];

export const KEYS: { keys: string[]; what: string; when: "prompt" | "working" }[] = [
  { keys: ["Enter"], what: "Send", when: "prompt" },
  { keys: ["Shift", "Enter"], what: "New line", when: "prompt" },
  { keys: ["Tab"], what: "Accept a /command or @file suggestion", when: "prompt" },
  { keys: ["@"], what: "Mention a file", when: "prompt" },
  { keys: ["!"], what: "Run a shell command", when: "prompt" },
  { keys: ["Ctrl", "R"], what: "Search your prompt history", when: "prompt" },
  { keys: ["Ctrl", "G"], what: "Edit the prompt in your editor", when: "prompt" },
  { keys: ["Shift", "Tab"], what: "Cycle modes: ask, auto-edit, auto, plan", when: "prompt" },
  { keys: ["Space"], what: "Hold to talk (voice on)", when: "prompt" },
  { keys: ["Esc", "Esc"], what: "Clear the draft", when: "prompt" },
  { keys: ["?"], what: "Show shortcuts", when: "prompt" },
  { keys: ["Esc"], what: "Stop the current turn, or say no to an approval", when: "working" },
  { keys: ["Ctrl", "O"], what: "Expand or collapse the latest tool output", when: "working" },
  { keys: ["Ctrl", "C"], what: "Cancel; twice exits", when: "working" },
  { keys: ["Ctrl", "D"], what: "Exit", when: "working" },
];
