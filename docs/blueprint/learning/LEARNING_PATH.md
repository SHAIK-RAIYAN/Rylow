# Learning Path (8 weeks, prerequisite-ordered)

**Purpose.** This is an ordered plan for learning everything Rylow uses. Each week matches what you need to understand before the corresponding milestone is built (M0 → M6), so you can review Gemini's work knowledgeably.
**Time budget.** About 6–8 hours a week. **Cost:** zero. Everything runs locally: Node, git, Ollama (optional), Docker (optional), and the free tiers of a few web services.
**Format.** Each week lists topics (numbered as in [LEARNING_GUIDE.md](LEARNING_GUIDE.md)), exercises (numbered as in [HANDS_ON_EXERCISES.md](HANDS_ON_EXERCISES.md)), and a **checkpoint**: a self-test you should pass before moving on.

```mermaid
flowchart LR
  W1[W1 Terminal + Node] --> W2[W2 TUI rendering + themes]
  W1 --> W3[W3 HTTP, streaming, providers]
  W3 --> W4[W4 Agent loop + tools]
  W4 --> W5[W5 Policy, sandbox, security]
  W4 --> W6[W6 Context engineering]
  W6 --> W7[W7 Multi-agent + protocols]
  W5 --> W7
  W7 --> W8[W8 Storage, packaging, CI, benchmarks]
```

## Prerequisites (before week 1)
- Comfortable with a terminal (cd, ls/dir, running commands) in PowerShell and in Git Bash or WSL.
- Basic JavaScript (variables, functions, objects, arrays). If you're new to it, spend a weekend on MDN's "JavaScript first steps".
- Node.js ≥ 22.19 installed (you have v24.22.0), plus git.

## Week 1: Terminal and Node fundamentals → supports M0
- **Topics:** 1 CLI vs TUI · 2 Terminal emulators, PTYs, shells · 3 ANSI/VT escapes · 10 TypeScript/Node/Bun/Rust · 11 Async I/O, streams, cancellation
- **Exercises:** E01, E02, E03, E04
- **Checkpoint:** You can explain why `rylow run --json` must never draw a TUI, write a script that cancels a running child process with `AbortController`, and print colored text with raw escape codes.

## Week 2: TUI rendering, input and themes → supports M0/M1 (spike S1)
- **Topics:** 4 Capability detection · 5 Unicode width · 6 Differential rendering and DEC 2026 · 7 Event-driven input · 8 Colors, themes, backgrounds · 9 Accessibility
- **Exercises:** E05, E06, E07, E08
- **Checkpoint:** You can say what Rylow can and can't do with the terminal background (paint, query, opt-in set, and what is out of reach); explain why `"👩‍💻".length` is wrong for layout; and describe the differential-rendering algorithm from memory.

## Week 3: Talking to models → supports M1/M3
- **Topics:** 12 HTTP · 13 Streaming/SSE · 14 Retries and rate limits · 15 Tokens · 16 Context windows · 17 Tool calling · 18 Structured outputs · 19 Reasoning/effort · 21 Catalog · 22 Provider adapters · 23 Prompt caching
- **Exercises:** E09, E10, E11, E12, E13
- **Checkpoint:** You can write an SSE parser that handles chunks split at awkward points; explain why DeepSeek returns HTTP 400 if `reasoning_content` isn't replayed when tools are present; and name the five protocol families.

## Week 4: The agent loop and tools → supports M1/M2
- **Topics:** 28 Agent loop · 29 Planning and ledger · 30 Tool schemas and execution · 31 Verification · 32 Idempotency · 24 API keys · 25 OAuth/PKCE · 26 Keychains · 27 Free tiers and data use
- **Exercises:** E14, E15, E16, E17
- **Checkpoint:** You can build a working mini-loop against a scripted mock model, with a `read_file` tool, a `maxTurns` guard and a doom-loop guard. You can also explain why Rylow can't offer Claude.ai subscription login.

## Week 5: Policy, sandboxing and security → supports M1/M2/M6
- **Topics:** 33 Approvals and policy · 34 Sandboxing · 62 Threat modeling · 63 Prompt injection · 64 Secrets and redaction · 65 Shell injection · 66 Path traversal · 68 Audit logs
- **Exercises:** E18, E19, E20, E21, E37, E38
- **Checkpoint:** You can walk five commands through Rylow's risk levels and modes; defeat (and then fix) your own path jail with a symlink; and explain why the Node `--permission` model is not a sandbox.

## Week 6: Context engineering → supports M2
- **Topics:** 35 Budgets · 36 Retrieval (grep, FTS5, embeddings) · 20 Embeddings · 37 Repo maps/tree-sitter · 38 LSP · 39 Compaction · 40 Memory · 41 Checkpoints
- **Exercises:** E22, E23, E24, E25, E26
- **Checkpoint:** You can draw the context packet order and explain why it is stable → volatile; describe T0/T1/T2 compaction and the ledger cross-check; and run an FTS5 recall query.

## Week 7: Multi-agent orchestration and protocols → supports M4/M5
- **Topics:** 42 Orchestrators and DAGs · 43 Worktrees · 44 Concurrency and budgets · 45 MCP · 46 ACP · 47 Agent Skills · 48 Git · 49 GitHub/Vercel · 50 Docker · 51 Local inference · 52 Web search/fetch
- **Exercises:** E27, E28, E29, E30, E31
- **Checkpoint:** You can explain why Rylow defaults to one writer and read-only subagents; list three things MCP 2026-07-28 changed; write a valid `SKILL.md`; and connect to a local MCP server.

## Week 8: Storage, packaging, CI and benchmarks → supports M1/M6
- **Topics:** 53 JSONL event logs · 54 SQLite/FTS5 · 55 Session recovery · 56 Config and migrations · 57 npm packaging · 58 Provenance · 59 CI · 60 Testing · 61 Benchmarking · 67 Supply chain
- **Exercises:** E32, E33, E34, E35, E36
- **Checkpoint:** You can pack and globally install a tiny CLI on Windows; explain the trusted-publishing requirements; write a 3×3 CI matrix; and design the 4-cycle long-context benchmark with its metrics.

## After week 8
- Re-read [ARCHITECTURE.md](../ARCHITECTURE.md) and [CANONICAL_SPEC.md](../CANONICAL_SPEC.md). Everything there should now make sense.
- Review each Gemini milestone PR against the relevant topic's "Failure modes & security" section.
- Keep [GLOSSARY.md](GLOSSARY.md) open while reviewing code.
