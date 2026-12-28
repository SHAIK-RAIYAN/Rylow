// The session's words, apart from its frames: tiny, so the page ships them up front (the phone
// list renders its headings at once) while the frames load lazily with session-steps.ts.
export const STEP_TEXT = {
  ask: {
    title: "Ask in plain words.",
    muted: "Rylow reads your project and gets to work."
  },
  reads: {
    title: "It reads your code first.",
    muted: "Then it tells you what it found."
  },
  edit: {
    title: "Every edit waits for your yes.",
    muted: "You see the exact change first."
  },
  command: {
    title: "Commands ask too.",
    muted: "What will run, and where, before it runs."
  },
  checks: {
    title: "It checks its own work.",
    muted: "Tests run, then it tells you what changed."
  },
  undo: {
    title: "Changed your mind?",
    muted: "/undo puts your files back."
  },
  themes: {
    title: "Make it yours.",
    muted: "21 themes, dark and light."
  },
  models: {
    title: "Bring any model.",
    muted: "Free, local, or your own key."
  }
} as const;

export const STEP_ORDER = ["ask","reads","edit","command","checks","undo","themes","models"] as const;
