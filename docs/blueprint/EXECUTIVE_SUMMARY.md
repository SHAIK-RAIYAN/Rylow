# Executive Summary — Rylow

**What Rylow is.** An open-source AI coding agent that runs in the terminal. It is installed from npm (`@rylow/cli`, command `rylow`) and runs on Windows, macOS and Linux. It works with hosted model providers through your own API keys and with free local models.

**How it competes.** Rylow does not compete on the number of models it supports. It competes on:
- **Verified task completion.** Work is checked, not claimed.
- **Context that survives long sessions.** A deterministic ledger plus a recall tool.
- **Execution safety.** A policy engine, a path jail and an OS sandbox.
- **A fast, themeable terminal UI that keeps scrollback.**
- **Honest auth and free-tier handling.**

All dates and facts below are as of **2026-11-15**. Evidence marks are explained in [README.md](README.md).

---

## 1. Recommended stack (and why)

| Layer | Choice | Why (evidence) |
|---|---|---|
| Language/runtime | **TypeScript on Node ≥ 22.19**. Bun is best-effort. | `npx`/`bunx` distribution with no native install. The official MCP (`@modelcontextprotocol/client@2.4.0`) and ACP (`@agentclientprotocol/sdk@2.7.0`) SDKs are TypeScript 🔎. Node 22/24/26 are LTS 📄. |
| Terminal UI | **Rylow's own `Renderer` interface over `@earendil-works/pi-tui`** (MIT, pure TS). **Ink 8** is the spike fallback. | pi-tui redraws only the lines that changed and uses synchronized output, and it keeps scrollback ✅. OpenTUI is rejected for now because it requires Node ≥ 26.4.0 and 8 native optional dependencies 🔎. That would break `npx` on Node 22/24. |
| Providers | **Own codecs over `fetch`, grouped into 5 protocol families** (openai-chat, openai-responses, anthropic-messages, google-genai, bedrock-converse) plus per-provider quirks | "OpenAI-compatible" is not drop-in. DeepSeek returns HTTP 400 unless `reasoning_content` is replayed whenever tools are present ✅. xAI rejects `stop` and the penalty parameters 📄. |
| Validation | zod 4 | Also a peer dependency of the ACP SDK 📄 |
| State | **Append-only JSONL event log** (source of truth), plus a rebuildable SQLite FTS5 index (`node:sqlite`) | FTS5 works on Node 24 with no native module 🖥 |
| Sandbox | macOS Seatbelt and Linux bubblewrap via **`@anthropic-ai/sandbox-runtime`** (Apache-2.0, beta). **Windows: approval-gated by default.** | Codex (bwrap since 0.115) and srt/Gemini CLI set the precedent ✅. srt on Windows is alpha and breaks Schannel TLS inside the sandbox ✅. |
| Secrets | OS keychain via `@napi-rs/keyring` (optional dependency). Fallback is a user-only file. | keytar has had no recent release 🔎 |
| Release | GitHub Actions plus npm trusted publishing (OIDC), with automatic provenance | Free for public repositories. Needs npm ≥ 11.5.1 in CI 📄 |

The full matrix is in [TECH_STACK_DECISION.md](TECH_STACK_DECISION.md). Five M0 spikes (S1–S5) must pass before the stack is locked.

## 2. Most important architectural decisions
1. **Everything is a typed event** (`@rylow/protocol`). The UI, persistence, the headless `--json` output, ACP and the audit log all consume the same event stream.
2. **A deterministic Task Ledger.** Code maintains the files changed, the commands run, check results and checkpoints from events, so compaction cannot lose them. The model maintains the plan and decisions through tools. Raw events are never deleted; the `recall` tool searches them.
3. **Tiered compaction.**
   - T0: clear stale tool output.
   - T1: a structured, schema-validated summary that is cross-checked against the ledger.
   - T2: re-attach the working set.

   The default cap is `context.maxTokens = 200k` even on 1M-window models, because of cost and "context rot".
4. **Policy is code.** Risk levels R0–R3 are assigned by Rylow, never by the model. There are five modes: plan, ask, auto-edit (the default in a trusted workspace), auto (only with an OS sandbox) and yolo. Deny rules win. Untrusted workspaces are forced into plan mode.
5. **One writer by default.** Subagents run in isolated contexts, are read-only unless given their own git worktree, and are capped at 3 concurrent and depth 1. The main agent re-verifies their work. Multi-agent runs cost about 15× the tokens and coding parallelizes poorly (Anthropic, Cognition 📄).
6. **Checkpoints use a shadow git repository.** Untracked files are captured too, and the user's git history is never touched.
7. **Inline terminal UI first.** Capabilities are probed with timeouts (kitty keyboard, OSC 11 background) and there are fallbacks down to a plain/ASCII mode. Rylow paints its own panel backgrounds. Changing the terminal's real background is opt-in and is restored on exit.

## 3. Provider authentication and free-tier caveats (⚡ fast-changing)
- **Anthropic: API key only.** Third-party apps may not offer Claude.ai subscription login or reuse Claude Code tokens ✅.
- **OpenAI: API key.** "Sign in with ChatGPT" (using a ChatGPT plan) is a **partner program that requires a client ID**. It stays feature-flagged off until OpenAI approves Rylow ✅.
- **Gemini API: a real free tier on several Flash and Flash-Lite models** ✅. Free-tier prompts may be used to improve Google's products and reviewed by humans, so Rylow **blocks the first send until the user acknowledges this** ✅. The terms differ in the EEA, UK and Switzerland. Pricing and routing change on 2026-12-01 ✅.
- **OpenRouter `:free` models:** 20 requests per minute. 50 per day under 10 purchased credits, 1,000 per day otherwise 📄.
- **Kimi Code** membership keys are allowed in third-party tools, but Rylow must send an honest User-Agent 📄.
- **Z.ai GLM Coding Plan** is restricted to an allowlist of tools that **does not include Rylow**. Only the pay-as-you-go API can be used 📄.
- **Local models** (Ollama, llama.cpp, vLLM, LM Studio) are free. Ollama even has an Anthropic-compatible subset 📄.
- **xAI, Mistral, Qwen, Groq, Together, Fireworks, Cerebras, Cohere, Bedrock and Azure:** API key or cloud identity. Their free tiers are **UNVERIFIED**.

Rylow never scrapes, proxies consumer subscriptions, or reuses another CLI's tokens.

## 4. Milestone order
`M0 Foundations & spikes` → `M1 Usable local agent` → `M2 Reliable harness & context` → `M3 Provider expansion` → `M4 Subagents, skills, MCP` → `M5 Ecosystem integrations` → `M6 Hardening & 1.0 release`.

Deliberate changes from the original proposal ([implementation/ROADMAP.md §1](implementation/ROADMAP.md)):
- **The openai-chat codec ships in M1.** That one codec gives Ollama, OpenRouter `:free`, OpenAI and custom endpoints, so real testing costs nothing from the start.
- **The policy engine and path jail ship in M1.**
- **The context engine and the macOS/Linux sandbox ship in M2, before provider expansion.**
- **The first `0.1.0-alpha` npm publish happens at the end of M1** to validate installs early.

Every milestone ships a working, tested product. The work is broken into PR-sized tasks in [implementation/TASK_BREAKDOWN.md](implementation/TASK_BREAKDOWN.md): 55 fully specified tasks for M0–M2, plus summary task tables for M3–M6 that are expanded at each milestone kick-off.

## 5. What is and is not verified

**Verified:**
- 45 claims were adversarially checked by 3 verifiers each, over two deep-research passes. 22 + 23 were confirmed and 5 refuted ([research/VERIFIED_FINDINGS.md](research/VERIFIED_FINDINGS.md)).
- Package versions, licenses and engines were checked directly against the npm registry.
- `@rylow/cli` is unclaimed on npm.
- `node:sqlite` FTS5 works.
- The PDF pipeline was tested locally.

**Extracted but not adversarially verified (📄):** Ink 8, the Node LTS schedule, npm trusted publishing, the OpenCode V2 permission schema, Cline, OpenHands, xAI, OpenRouter, Ollama, Kimi and Z.ai.

**Not verified:**
- Claw Code's current status. It is treated as a non-reference.
- Codex's Windows sandbox backend.
- Most provider free tiers other than Gemini and OpenRouter.
- The GitHub and Vercel MCP server details.
- The web-search API free tiers.
- How Google Antigravity loads rules and skills.
- How `bunx` chooses a runtime.

None of the **performance targets** have been measured yet; they are targets to check in spikes and benchmarks.

## 6. Owner decisions needed
1. **License:** Apache-2.0 is recommended.
2. **Create the npm org `@rylow`** (free for public packages) and a public GitHub repo, before the end of M1.
3. **A domain for the theme `$schema` and the MCP client-metadata (CIMD) URL.** `rylow.dev` is a placeholder. GitHub Pages works at zero cost.
4. **Whether to apply for OpenAI "Sign in with ChatGPT".** It is optional, and API keys work regardless.

## 7. Highest-risk open questions
1. **TUI spike S1:** pi-tui adapter or Ink 8, judged on flicker, Windows conhost and grapheme alignment.
2. **Windows execution safety.** There is no mature zero-cost OS sandbox, so Windows stays approval-only unless the srt alpha or Docker proves workable.
3. **Context retention across 4 or more compactions with real, cheap models.** The targets are set ([PRODUCT_REQUIREMENTS §4](PRODUCT_REQUIREMENTS.md)), but they are unmeasured until M2's benchmark.
4. **Fast-changing external facts:** MCP 2026-07-28 support in the SDKs, ACP SDK API churn, provider auth programs and Gemini pricing. Task M0-T14b re-checks them.

## 8. Next step
Follow [README.md → "How the owner uses this folder"](README.md#how-the-owner-uses-this-folder), then paste the first message in [handoff/GEMINI_IMPLEMENTATION_PROMPT.md §A](handoff/GEMINI_IMPLEMENTATION_PROMPT.md) into Antigravity.
