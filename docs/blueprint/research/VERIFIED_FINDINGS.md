# Verified Findings (adversarially verified)

**Purpose.** This file is the complete record of the claims that survived adversarial verification in Rylow's two deep-research passes, reproduced closely from the raw workflow output in `research/raw/`.

**Method.** Each pass split the question into 5 search angles and fetched 24–25 sources. Claims were extracted from those sources, and the top 25 per pass were checked by 3 independent verifier agents, each voting confirm or refute. A claim was killed when 2 of 3 refuted it. Confirmed claims were then merged into synthesized findings.

| Pass | Agents | Sources fetched | Claims extracted | Claims verified | Confirmed | Refuted | Synthesized findings |
|---|---|---|---|---|---|---|---|
| 1 | 106 | 24 | 110 | 25 | 22 | 3 | 12 |
| 2 | 107 | 25 | 124 | 25 | 23 | 2 | 13 |

Total: **45 confirmed claims** (22 + 23), merged into **25 synthesized findings** (12 + 13), plus **5 refuted claims** (3 + 2). Research date: **2026-11-15**. Facts flagged as fast-changing need re-checking before implementation.

Evidence legend used across the blueprint: ✅ verified by 3-vote check · 📄 extracted from a primary source, not adversarially verified · 🔎 checked directly in the npm registry · 🧠 background knowledge, needs checking.


---

## Pass 1 — per-claim verification votes

- `3-0` ✅ Pi has no built-in permission system or…
- `3-0` ✅ Pi is split into separately published np…
- `3-0` ✅ By design, Pi is a minimal harness that…
- `3-0` ✅ OpenCode ships on npm as a scoped global…
- `1-2` ❌ OpenCode has two built-in primary agents…
- `3-0` ✅ Hermes Agent is written in Python. Its c…
- `0-3` ❌ Hermes runs multiple tool calls concurre…
- `1-2` ❌ Context compression starts as a prefligh…
- `3-0` ✅ Anthropic forbids third-party apps such…
- `3-0` ✅ Developers building products on Claude,…
- `3-0` ✅ Third-party developers may not collect,…
- `3-0` ✅ Sign-in and plan usage are separate perm…
- `3-0` ✅ OpenAI's 'Sign in with ChatGPT' is a gen…
- `3-0` ✅ OpenAI officially lists coding-agent app…
- `3-0` ✅ The Gemini Developer API has a real free…
- `3-0` ✅ In DeepSeek's thinking mode, when a requ…
- `3-0` ✅ On the free tier, prompts and responses…
- `3-0` ✅ OpenTUI has a native core written in Zig…
- `3-0` ✅ DeepSeek returns chain-of-thought in a n…
- `3-0` ✅ pi-tui uses differential rendering: on n…
- `3-0` ✅ OpenCode uses OpenTUI in production at l…
- `3-0` ✅ pi-tui wraps every update in synchronize…
- `3-0` ✅ Applications can detect kitty keyboard p…
- `3-0` ✅ The protocol is opt-in and layered throu…
- `3-0` ✅ Anthropic reports that Claude Code's com…

## Pass 1 — synthesized findings

### P1-F01 — confidence: high · vote 3-0 (merged [0], [2])

Reference architecture to adopt: Pi is a TypeScript monorepo split into separately published npm packages with clean layers. @earendil-works/pi-ai is a unified multi-provider LLM API, pi-agent-core is the agent runtime (tool calling and state), pi-coding-agent is the CLI, and pi-tui is a TUI library with differential rendering. Newer packages are pi-durable (durable conversation/task/document runtime) and pi-telemetry. Pi runs interactively, in print/JSON mode, over RPC, or through a TypeScript SDK. Rylow should copy this layering (provider package / runtime / CLI / TUI / durable state) and offer headless JSON and RPC modes from M0–M1, which also makes mock-provider testing straightforward.

**Evidence:** The README packages table lists every package with the quoted descriptions. npm confirms each is published separately at 1.5.2. The npm creation dates fit 'newer': pi-ai and pi-tui on 2026-05-07, pi-telemetry on 2026-08-06, pi-durable on 2026-09-19. The README also states the four run modes. A seventh package, @earendil-works/chord, also exists. Vote 3-0 on [0] and [2].

**Sources:** https://github.com/earendil-works/pi; npm registry (npm view @earendil-works/* — v1.5.2, modified 2026-11-10)

### P1-F02 — confidence: high · vote 3-0 (merged [1], [2])

Where Rylow can do better than Pi (safety and built-in features): Pi has no built-in permission system or sandbox. It runs with the full permissions of the launching user and leaves isolation to containers (the Gondolin micro-VM extension, Docker, or OpenShell). Approval gates are opt-in extensions only, such as the example permission-gate.ts that hooks tool_call. By design Pi also leaves out subagents and plan mode and pushes them to extensions, skills, prompt templates and themes shared as npm or git packages. Rylow's differentiator should be first-class execution safety (risk classification, approvals, sandboxing) and built-in subagents, while keeping Pi's npm/git package model for extensions, skills and themes.

**Evidence:** README: 'Pi does not include a built-in permission system for restricting filesystem, process, network, or credential access ... runs with the permissions of the user and process that launched it.' It also says 'Pi ships with powerful defaults but skips features like sub-agents and plan mode.' The repo ships examples/extensions/permission-gate.ts. Vote 3-0 on [1] and [2].

**Sources:** https://github.com/earendil-works/pi

### P1-F03 — confidence: high · vote 3-0 (merged [17], [18])

TUI rendering approach (pure TypeScript): pi-tui uses differential rendering. It diffs the new frame against the previous lines, rewrites only the range from the first to the last changed line using relative cursor moves and per-line erase (CSI 2K), and does a full clear-and-redraw when the width changes, when a change lands above the viewport, and in a few other cases (height change, deletions, opt-in clear-on-shrink). Every content update is wrapped in DEC mode 2026 synchronized output (CSI ?2026h … CSI ?2026l) so it appears atomically without flicker. This is a proven, dependency-free model that Rylow can match or reuse, and it avoids shipping native binaries through npx/bunx.

**Evidence:** The README describes a three-strategy renderer: first render without clearing scrollback, full re-render on width change or a change above the viewport, and a normal differential update. The verifiers checked dist/tui.js doRender and found the firstChanged/lastChanged diff, forced full renders for widthChanged and firstChanged < prevViewportTop, and the 2026 wrapping on all three content paths. Two details differ from the README: there is no CSI J clear-to-end (per-line 2K instead), and unchanged lines inside the changed range are rewritten too. Mode 2026 is ignored by terminals that do not support it. Vote 3-0 on [17] and [18].

**Sources:** https://cdn.jsdelivr.net/npm/@earendil-works/pi-tui@0.80.2/README.md; https://cdn.jsdelivr.net/npm/@earendil-works/pi-tui@0.80.2/dist/tui.js

### P1-F04 — confidence: high · vote 3-0 (merged [15], [16])

TUI rendering approach (native): OpenTUI's core is written in Zig. @opentui/core exposes it to TypeScript, and @opentui/react and @opentui/solid add React and Solid renderers. Shipping it via npm means eight platform-specific optionalDependencies (linux x64/arm64 glibc+musl, darwin x64/arm64, win32 x64/arm64). The current registry engines field is bun >=1.3.14 and node >=26.4.0. OpenCode uses OpenTUI in production: its root package.json pins @opentui/core, @opentui/solid and @opentui/keymap at 0.8.4, and in the window 2026-10-15 to 2026-11-13 @opentui/core had about 6.0M npm downloads and opencode-ai about 15.8M. For Rylow, OpenTUI is credible at scale, but its native-binary packaging and high Node minimum make `npx -y @rylow/cli` on Node more fragile than a pure-TS renderer.

**Evidence:** The README says 'It is written in Zig. ... You write TypeScript directly or through React and Solid' and 'OpenCode uses OpenTUI in production for millions of users' (self-reported). The registry shows @opentui/core 0.9.0 with eight per-platform optionalDependencies and engines bun>=1.3.14, node>=26.4.0. OpenCode's manifest confirms the dependency. Download counts are not user counts. Vote 3-0 on [15] and [16].

**Sources:** https://cdn.jsdelivr.net/gh/anomalyco/opentui@main/README.md; https://registry.npmjs.org/@opentui/core/latest; https://github.com/anomalyco/opencode (root package.json)

### P1-F05 — confidence: high · vote 3-0 (merged [19], [20])

Keyboard input should be capability-detected, not assumed: to detect kitty keyboard protocol support, send CSI ? u followed by a DA1 request. If only the DA1 reply arrives, the protocol is unsupported and the app falls back to legacy key handling. The protocol is opt-in through bit flags: 1 disambiguate, 2 event types, 4 alternate keys, 8 all keys as escapes, 16 associated text. The minimal pattern is to push CSI > 1 u and pop with CSI < u. A full-screen TUI must push after entering the alternate screen and pop just before leaving it, because main and alternate screens keep separate stacks. It must also pop on every exit path it can catch. Detection needs a read timeout (important over SSH), and under tmux/screen the multiplexer may answer for the outer terminal.

**Evidence:** Spec text: 'If an answer for the device attributes is received without getting back an answer for the progressive enhancement the terminal does not support this protocol.' The Quickstart says 'send CSI > 1 u at startup, then CSI < u at exit to restore whatever the keyboard mode was before.' The spec lists Microsoft Terminal, iTerm2, WezTerm, foot, ghostty, alacritty and xterm.js as implementers. Flag 1 keeps Enter, Tab and Backspace as legacy bytes, so a crash leaves the terminal degraded rather than unusable. Vote 3-0 on [19] and [20].

**Sources:** https://sw.kovidgoyal.net/kitty/keyboard-protocol/

### P1-F06 — confidence: high · vote 3-0 (merged [5], [6], [7])

Anthropic auth policy, which fixes Rylow's Claude support as API-key only: Anthropic forbids third-party developers from offering Claude.ai login, from routing requests through Free/Pro/Max/Ultra plan credentials on behalf of users, and from collecting, storing or intermediating Claude.ai credentials or session tokens. Developers building products, including Agent SDK users, should use API key authentication via Claude Console or a supported cloud provider (e.g., Bedrock). Rylow therefore must not implement Claude subscription OAuth or import or reuse Claude Code's tokens. Anthropic says it may enforce this without notice. The only exception is end users signing in to the unmodified Claude Code binary, which does not cover Rylow.

**Evidence:** Verbatim: 'Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users.' Also: 'developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow.' And: 'Developers building products ... including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider.' Fetched live 2026-11-15. Vote 3-0 on [5], [6] and [7].

**Sources:** https://code.claude.com/docs/en/legal-and-compliance

### P1-F07 — confidence: high · vote 3-0 (merged [8], [9], [10])

OpenAI subscription login is possible only through a partner-gated program: 'Sign in with ChatGPT' lets participating third-party apps sign users in with a ChatGPT account. Using the user's ChatGPT plan is optional, is limited to eligible Go, Plus, Pro and Business subscribers, and counts against existing plan limits. Signing in and using the plan are separate permissions that the user approves, and some apps (Airtable, Canva, GitLab, HubSpot, Supabase) are sign-in only. Coding agents listed with plan usage include Hermes Agent, Kilo Code, Amp Code, Warp and Devin. OpenClaw, OpenCode, Pi and T3 appear under open-source integrations without saying whether they get plan usage. Cline is not listed. The docs include a 'Request a client ID' page, so Rylow would have to apply and be approved. Until then, OpenAI support should be API-key based.

**Evidence:** The live page lists 'Apps with ChatGPT plan usage: Amp Code, Conductor, Dactyl, Devin*, Hermes Agent, Hyperagent, Kilo Code, Lovable (coming soon), Notion, Vercel, Vorflux, Warp' and 'Open-source integrations: OpenClaw, OpenCode, Pi, T3'. It says 'Signing in and using your plan are separate permissions.' Press reports place the expansion around DevDay (Sep 29, 2026) with about 16 partners. Business admins can cap usage per app. Vote 3-0 on [8], [9] and [10].

**Sources:** https://developers.openai.com/codex/sign-in-with-chatgpt (now 308 → https://learn.chatgpt.com/docs/sign-in-with-chatgpt)

### P1-F08 — confidence: high · vote 3-0 (merged [11], [12])

Free development option, with a data-use warning: the Gemini Developer API has a genuine 'Free of charge' tier for gemini-4-hydrogen, gemini-3.8-flash, gemini-3.6-flash, gemini-3.5-flash-lite and gemini-3.1-flash-lite, plus some older models such as 2.5-pro/flash. Frontier models gemini-4-carbon, gemini-4-argon and gemini-3.1-pro-preview are not free. Free-tier prompts and responses are used to improve Google's products and may be read by human reviewers. Paid-tier content is not, apart from an invite-only Contributor tier. Rylow must warn free-tier users before it sends source code, with regional nuance: in the EEA, UK and Switzerland the paid-service data terms apply to all usage. Rylow should link the terms page rather than hard-code the rules.

**Evidence:** The pricing page's Free Tier column shows the listed models as 'Free of charge' and states 'Gemini 4 Carbon is not available on the Free tier.' Per-model 'Used to improve our products' rows read Free Yes / Paid No. The terms tell users not to submit sensitive or confidential information to Unpaid Services. The page gives pricing effective through 2026-11-30 with changes from 2026-12-01. Rate limits are on a separate page that was not verified. Vote 3-0 on [11] and [12].

**Sources:** https://ai.google.dev/gemini-api/docs/pricing (301 → https://aistudio.google.com/docs/pricing); https://ai.google.dev/gemini-api/terms (→ aistudio.google.com/docs/terms, effective 2026-03-23)

### P1-F09 — confidence: high · vote 3-0 (merged [13], [14])

'OpenAI-compatible' is not drop-in, as DeepSeek shows: thinking mode returns chain-of-thought in a non-standard reasoning_content field next to content. Whenever a request includes tools, which is always the case for a coding agent, reasoning_content from all previous assistant turns must be passed back, including turns without tool calls, or the API returns HTTP 400. Without tools it is ignored. Rylow's provider layer therefore needs per-provider message codecs that preserve and replay provider-specific reasoning fields. A lowest-common-denominator OpenAI schema is not enough.

**Evidence:** Docs: 'the reasoning_content must be fully passed back to the API in all subsequent requests ... even for turns where the model did not perform a tool call ... If your code does not correctly pass back reasoning_content, the API will return a 400 error.' The docs use deepseek-flash and deepseek-v4-pro (2026 era). Independent reports of the same 400 come from Cursor, n8n, Zed and opencode. Older deepseek-reasoner docs said the opposite, so this has changed before. Vote 3-0 on [13] and [14].

**Sources:** https://api-docs.deepseek.com/guides/thinking_mode/

### P1-F10 — confidence: high · vote 3-0 ([4])

Provider normalization pattern from Hermes Agent (Python): the loop lives in an AIAgent class (run_agent.py is a facade, the body is agent/conversation_loop.py run_conversation()), with turn phases split into agent/turn_*.py modules (prep, API call, API error, overflow, truncation, recovery). It supports three main API modes, chat_completions, codex_responses (Responses API) and anthropic_messages (native via adapter), all normalized internally to OpenAI-style role/content/tool_calls dicts. An opt-in codex_app_server mode bypasses the loop. Rylow can take the idea of explicit per-phase turn handlers, including overflow, truncation and recovery. Given the DeepSeek finding, its internal format should be richer than plain OpenAI dicts so it can carry reasoning blocks, signatures and cache markers.

**Evidence:** The docs say 'run_agent.py is now a thin facade' and 'All modes converge on OpenAI-style role/content/tool_calls dicts internally.' The repo contains conversation_loop.py, about 40 turn_*.py modules, anthropic_adapter.py and codex_responses_adapter.py. run_agent.py is still about 1,581 lines. Note: claims about Hermes's ThreadPoolExecutor tool concurrency, its IterationBudget defaults and its compression thresholds were refuted or unconfirmed.

**Sources:** https://hermes-agent.nousresearch.com/docs/developer-guide/agent-loop; https://github.com/NousResearch/hermes-agent (pushed 2026-11-14)

### P1-F11 — confidence: high · vote 3-0 ([3])

Distribution precedent: OpenCode v2 ships on npm as the scoped package @opencode/cli (latest 2.3.0; npm i -g, with bun/pnpm/yarn as alternatives). It also has a curl installer to $HOME/.opencode/bin, a Homebrew tap (opencode-v2) plus a homebrew-core formula, pacman/AUR, mise and Nix. The older unscoped opencode-ai (1.19.5) shipped a native binary with os/cpu fields. A scoped @rylow/cli package plus optional native installers is an established pattern. The 1.x→2.x package rename shows how much churn a package rename brings, so Rylow should settle on @rylow/cli from the start.

**Evidence:** README install lines quoted verbatim. npm shows @opencode/cli latest=2.3.0 with repository anomalyco/opencode, and opencode-ai at 1.19.5. Fast-changing. Vote 3-0 on [3].

**Sources:** https://github.com/anomalyco/opencode; npm registry (@opencode/cli, opencode-ai)

### P1-F12 — confidence: medium · vote 3-0 ([21])

Context compaction guidance: Anthropic says Claude Code compacts by having the model summarize history, keeping architectural decisions, unresolved bugs and implementation details and dropping redundant tool outputs. It continues with the summary plus the five most recently accessed files. Tool-result clearing is 'one of the safest lightest touch forms of compaction.' For Rylow this suggests tiered compaction: first clear stale tool results, then produce a structured summary with explicit fields for decisions, open bugs, files changed and task state, then re-attach recently touched files.

**Evidence:** Verbatim from the Sep 29, 2025 article: 'preserves architectural decisions, unresolved bugs, and implementation details ... discarding redundant tool outputs or messages ... One of the safest lightest touch forms of compaction is tool result clearing.' This is a single first-party vendor source, about 14 months old, and gives design guidance rather than measured retention results across multiple compactions. Vote 3-0 on [21].

**Sources:** https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents


**Pass 1 synthesizer caveats:** Coverage is narrow. Only 22 claims survived, and they leave whole parts of the question unanswered: the MCP spec and TypeScript SDK, ACP status, LSP, Agent Skills, GitHub/Vercel MCP vs APIs, web search APIs, OS sandboxing (Seatbelt, Landlock, bubblewrap, Windows), OS keychain libraries, path jails, npm bin/Windows shims, provenance, auto-update, and CI. None of these has a verified finding. On reference projects, nothing was verified about Codex CLI, OpenHands, Cline or Claw Code (including its maintenance status). For providers, only Anthropic, OpenAI sign-in, Gemini and DeepSeek have evidence; xAI, Mistral, Qwen, Kimi, GLM, the aggregators and local runtimes do not. On the TUI side, Ink and Ratatui were not compared, and there is no verified evidence on Windows console behaviour, grapheme width, OSC 10/11 color queries, truecolor detection or startup time. The stack recommendation (pure-TS differential renderer over OpenTUI for Node npx) is my inference from packaging facts (native optional deps, node>=26.4.0 engines), not from a benchmark. Refuted or unconfirmed items: the OpenCode build/plan Tab-mode permission model, Hermes's concurrent tool execution and iteration budgets, and Hermes's compression thresholds were not confirmed, so do not rely on them. Several facts change quickly: Anthropic and OpenAI auth policies (the OpenAI program launched around Sep 2026, the doc URL has moved, and the partner list is changing), Gemini pricing and free-tier model lists (a pricing change takes effect 2026-12-01, and model names come only from the page as of 2026-11-15), DeepSeek's reasoning_content rules (reversed relative to older R1 docs), and OpenTUI/Pi/OpenCode versions and engines. The compaction guidance is a single vendor blog post and offers no measured retention across 3–4+ compaction cycles. OpenCode's 'millions of users' is self-reported; the downloads are verified, user counts are not.

**Pass 1 open questions:**
- Can OpenTUI run reliably on Node (not just Bun) and in Windows Terminal, PowerShell and cmd conhost? Would its node>=26.4.0 engines requirement and native optional deps break `npx -y @rylow/cli` for typical users, compared with a pure-TS pi-tui-style renderer? (This needs startup-time and Windows-console benchmarks.)
- What is a credible zero-budget execution sandbox on Windows and in WSL, comparable to macOS Seatbelt or Linux Landlock/bubblewrap? How do Codex CLI and others implement it today? None of the surviving evidence covered OS sandboxing.
- Would an open-source CLI like Rylow be approved for an OpenAI 'Sign in with ChatGPT' client ID with plan usage? And do any other providers (Gemini, xAI, Qwen, Kimi, GLM) officially allow third-party CLI OAuth or subscription login?
- Does structured compaction (decisions, open bugs, files changed, task state, plus re-attached recent files) keep planted facts and task state intact across 3–4+ compaction cycles? Which public long-horizon benchmark or harness could Rylow run with mock and local models to measure this?


---

## Pass 2 — per-claim verification votes

- `3-0` ✅ Multi Round-Trip Requests (MRTR) replace…
- `3-0` ✅ MCP revision 2026-07-28 makes the protoc…
- `3-0` ✅ Roots, Sampling and Logging are deprecat…
- `3-0` ✅ For client registration, OAuth 2.0 Dynam…
- `3-0` ✅ In MCP 2025-11-25, authorization is opti…
- `3-0` ✅ MCP servers MUST implement OAuth 2.0 Pro…
- `3-0` ✅ The spec ranks client registration as fo…
- `3-0` ✅ MCP clients MUST use PKCE with the S256…
- `3-0` ✅ ACP is built on JSON-RPC and reuses MCP…
- `3-0` ✅ In ACP's architecture, the editor (clien…
- `3-0` ✅ ACP uses JSON-RPC notifications to strea…
- `0-3` ❌ The official TypeScript library for the…
- `3-0` ✅ Under the Agent Skills spec, a skill is…
- `3-0` ✅ The only required frontmatter fields are…
- `3-0` ✅ The optional frontmatter fields are lice…
- `3-0` ✅ ACP is a standardized protocol for commu…
- `3-0` ✅ Skills load in three stages. About 100 t…
- `3-0` ✅ Starting with Codex 0.115, the Linux san…
- `1-2` ❌ Codex CLI uses platform-native sandboxin…
- `3-0` ✅ @anthropic-ai/sandbox-runtime (srt) is A…
- `3-0` ✅ Codex has three sandbox modes: read-only…
- `3-0` ✅ Network access is denied by default and…
- `3-0` ✅ Windows support is alpha. It runs the pr…
- `3-0` ✅ Gemini CLI offers several sandbox backen…
- `3-0` ✅ On macOS, the default Seatbelt profile i…

## Pass 2 — synthesized findings

### P2-F01 — confidence: high · vote 3-0

MCP 2026-07-28 is the current revision (target it, not 2025-11-25), and it makes the protocol stateless. It removes the initialize/notifications/initialized handshake and protocol-level sessions, including the Mcp-Session-Id header on Streamable HTTP. Every request carries io.modelcontextprotocol/protocolVersion and clientCapabilities in _meta. Servers MUST implement the server/discover RPC; clients may call it but don't have to. On Streamable HTTP the MCP-Protocol-Version header is still sent. The revision stays backward compatible with handshake-based revisions (2025-11-25 and earlier), so a Rylow client needs to speak both.

**Evidence:** The changelog's major changes list SEP-2567 (sessions and Mcp-Session-Id removed), SEP-2575 (stateless, _meta version and capabilities) and server/discover as a MUST. The versioning page says 'The current protocol version is 2026-07-28'.

**Sources:** https://modelcontextprotocol.io/specification/2026-07-28/changelog; https://modelcontextprotocol.io/specification/versioning

### P2-F02 — confidence: high · vote 3-0

MCP 2026-07-28 replaces server-initiated requests (roots/list, sampling/createMessage, elicitation/create) with Multi Round-Trip Requests (MRTR). The server returns resultType: input_required with inputRequests, and the client retries the original request with inputResponses. Every result now has a required resultType field, either complete or input_required. Clients MUST treat a result from an older server that omits resultType as complete. notifications/elicitation/complete and elicitationId are removed.

**Evidence:** Major changes #7 (SEP-2322, MRTR) and #8 (required resultType). The versioning page confirms 2026-07-28 is the current revision.

**Sources:** https://modelcontextprotocol.io/specification/2026-07-28/changelog

### P2-F03 — confidence: high · vote 3-0

Deprecations in MCP 2026-07-28: Roots, Sampling and Logging (SEP-2577). They keep working for a deprecation window of at least 12 months, with earliest removal in a revision on or after 2027-07-28, but new implementations should not add them. Suggested replacements: call LLM provider APIs directly instead of Sampling, and log to stderr or OpenTelemetry instead of Logging. Their wire mechanics have already changed (logging/setLevel moves into per-request _meta, notifications/roots/list_changed is removed). The legacy HTTP+SSE transport is formally Deprecated, with earliest removal only three months after SEP-2596 reaches Final, and implementers should migrate to Streamable HTTP. Blueprint: support stdio and Streamable HTTP only, and don't build Sampling, Roots or Logging.

**Evidence:** The changelog's Deprecated items 1–2 and SEP-2596 (lifecycle policy). The deprecated-features registry lists the removal dates.

**Sources:** https://modelcontextprotocol.io/specification/2026-07-28/changelog; https://modelcontextprotocol.io/specification/2026-07-28/deprecated

### P2-F04 — confidence: high · vote 3-0

MCP authorization is OPTIONAL. HTTP-based transports SHOULD conform to the authorization spec. stdio implementations SHOULD NOT use the OAuth flow and should read credentials from the environment instead. This is the same in 2025-11-25 and 2026-07-28. Blueprint: pass env-based secrets to stdio servers, and run OAuth only for remote Streamable HTTP servers.

**Evidence:** The Protocol Requirements text ('Authorization is OPTIONAL… STDIO transport SHOULD NOT follow this specification, and instead retrieve credentials from the environment') appears word for word in both revisions.

**Sources:** https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization; https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization

### P2-F05 — confidence: high · vote 3-0

MCP OAuth client requirements, which are the same in 2025-11-25 and 2026-07-28 except where 2026-07-28 adds to them. (1) Discovery: servers MUST implement RFC 9728 Protected Resource Metadata. Clients MUST take the resource_metadata URL from WWW-Authenticate on a 401. If it isn't there, they fall back to the well-known URIs, path-specific first (/.well-known/oauth-protected-resource/<path>) and root second. Clients MUST support both RFC 8414 and OIDC Discovery for authorization server metadata. (2) PKCE: clients MUST implement PKCE (OAuth 2.1 §7.5.2), MUST use S256 when technically capable, and MUST refuse to proceed if code_challenge_methods_supported is absent from either kind of metadata. (3) Added in 2026-07-28: clients MUST validate a present RFC 9207 iss parameter before redeeming the authorization code, MUST check that the issuer in metadata matches, and MUST key persisted credentials by issuer identifier. They must never reuse credentials with a different authorization server, and must re-register when the authorization server changes.

**Evidence:** Normative MUST text verified on both revisions. SEP-2468 covers iss validation and SEP-2352 covers issuer-keyed credentials.

**Sources:** https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization; https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/authorization-server-discovery; https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations; https://modelcontextprotocol.io/specification/2026-07-28/changelog

### P2-F06 — confidence: high · vote 3-0

Client registration order, which the spec gives as a SHOULD for clients that support every option: pre-registered credentials, then Client ID Metadata Documents (CIMD, advertised through client_id_metadata_document_supported), then Dynamic Client Registration (RFC 7591, registration_endpoint), then asking the user to enter client details. For CIMD, the client_id is an HTTPS URL with a path, and the metadata document MUST include client_id, client_name and redirect_uris. In 2026-07-28, DCR is formally deprecated in favor of CIMD but kept for backward compatibility, and DCR requests must now include application_type (SEP-837). Blueprint: host a CIMD document for Rylow (for example on the project site) and keep DCR as a fallback.

**Evidence:** The priority list and CIMD rules are quoted verbatim from 2025-11-25 and unchanged in 2026-07-28. Deprecated item 4 (PR #2858) deprecates DCR.

**Sources:** https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization; https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration; https://modelcontextprotocol.io/specification/2026-07-28/changelog

### P2-F07 — confidence: high · vote 3-0

The Agent Client Protocol (ACP) is a standard JSON-RPC protocol between code editors (clients) and AI coding agents. Its one standard transport is stdio: the editor starts the agent as a subprocess on demand and messages travel over stdin/stdout. Custom transports are allowed, and a Streamable HTTP remote transport is being drafted in an RFD. Agents stream updates through session/update notifications. Requests go both ways. The client calls initialize, authenticate, session/new, session/prompt, and optionally session/load and session/set_mode. The agent calls session/request_permission for tool calls, and optionally fs/read_text_file, fs/write_text_file, terminal/* and elicitation/create. ACP reuses MCP types where it can: its ContentBlock is a superset of the MCP 2025-06-18 ContentBlock, so MCP tool output can be forwarded unchanged. Rylow can therefore expose an 'acp' stdio mode next to its TUI and share content-mapping code with its MCP layer.

**Evidence:** Quotes: 'built on JSON-RPC, and re-uses MCP types where possible', 'the editor boots the agent sub-process on demand… all communication happens over stdin/stdout', and 'makes heavy use of JSON-RPC notifications… bidirectional requests'.

**Sources:** https://agentclientprotocol.com/overview/architecture; https://agentclientprotocol.com/protocol/transports; https://agentclientprotocol.com/protocol/overview; https://agentclientprotocol.com/protocol/content

### P2-F08 — confidence: medium · vote 3-0 (but a related package/version claim was refuted 0-3)

The official ACP TypeScript SDK (repo agentclientprotocol/typescript-sdk; verifiers saw npm @agentclientprotocol/sdk 2.7.0, Apache-2.0) has a builder API in its default stable v1 entry point. Agents use agent({name}), then onRequest(methods.agent.initialize, …), then connect(stream). Clients use client({name}) with onRequest/onNotification, then connectWith(stream, async ctx => …). Stream is a transport-agnostic pair of WHATWG readable and writable streams, and ndJsonStream(output, input) is the usual way to build one. The SDK also ships /unstable and /experimental/v2 entry points, which may change incompatibly. Older releases used AgentSideConnection/ClientSideConnection classes, so pin the SDK version.

**Evidence:** The README's 'Explore the API' section and the declarations in the published d.ts. Confidence is reduced because a separate claim giving the package name, license and version 2.7.0 as fact was refuted 0-3 (the repo shows no tagged releases), and the API changes quickly.

**Sources:** https://github.com/agentclientprotocol/typescript-sdk; npm tarball @agentclientprotocol/sdk@2.7.0 (dist/v1/stable/acp.d.ts)

### P2-F09 — confidence: high · vote 3-0

Agent Skills standard (agentskills.io). A skill is a directory with a required SKILL.md file: YAML frontmatter followed by Markdown. scripts/, references/ and assets/ are recommended optional directories, not a closed list, so loaders must accept any other files. Required frontmatter: name, 1–64 characters of lowercase a-z, 0-9 and hyphens, with no hyphen at the start or end, no '--', and matching the parent directory name; and description, 1–1024 characters and non-empty. Optional frontmatter: license; compatibility (1–500 characters); metadata (a string-to-string map); allowed-tools (an experimental space-separated list of pre-approved tools, e.g. 'Bash(git:*) Read', whose support varies by agent). Progressive disclosure has three stages. About 100 tokens of name and description load at startup for every skill. The body (under 5000 tokens recommended, SKILL.md under 500 lines) loads on activation. Resources load only when needed.

**Evidence:** The frontmatter table, field sections and Progressive disclosure section were verified verbatim on 2026-11-15. There is a single source, but it is the canonical spec.

**Sources:** https://agentskills.io/specification

### P2-F10 — confidence: high · vote 3-0

OpenAI Codex CLI sandboxing. There are three modes: read-only, workspace-write and danger-full-access, chosen with --sandbox/-s. The default for trusted, version-controlled workspaces is workspace-write, which allows writes only in the workspace and keeps network off unless [sandbox_workspace_write] network_access = true is set. Codex may start in read-only until the directory is trusted. --dangerously-bypass-approvals-and-sandbox (alias --yolo) turns off both sandbox and approvals. On Linux, since 0.115 the sandbox uses bubblewrap: the first bwrap on PATH, otherwise a bundled helper that needs unprivileged user namespaces. WSL1 has been unsupported since 0.115 (it was supported through 0.114). Newer permission profiles and an experimental network proxy now sit on top of the sandbox modes.

**Evidence:** The official docs (since moved to learn.chatgpt.com) give the mode list, the network_access key and the --yolo alias, and say: 'Starting in Codex 0.115, the Linux sandbox moved to bubblewrap… WSL1 is no longer supported.' AppArmor on Ubuntu 24.04 can block user namespaces even when bwrap is installed.

**Sources:** https://developers.openai.com/codex/concepts/sandboxing (308 → learn.chatgpt.com/docs/sandboxing); https://learn.chatgpt.com/docs/agent-approvals-security.md; https://learn.chatgpt.com/docs/developer-commands?surface=cli; https://learn.chatgpt.com/docs/windows/wsl.md

### P2-F11 — confidence: high · vote 3-0

Anthropic's @anthropic-ai/sandbox-runtime (srt; Apache-2.0; repo anthropics/sandbox-runtime, formerly anthropic-experimental) is an OS-level sandbox built for Claude Code. It wraps arbitrary processes, MCP servers and bash commands without a container. On macOS it runs sandbox-exec with Seatbelt profiles generated on the fly. On Linux it uses bubblewrap. Network is denied by default and opened per domain; deniedDomains takes precedence, and an optional :port is allowed. On Linux the sandbox is cut off from the host network namespace and reaches out only through host proxies on bind-mounted Unix sockets. On macOS the Seatbelt profile allows just one localhost port. HTTP/HTTPS goes through an HTTP proxy and other TCP through a SOCKS5 proxy, both of which enforce the allow and deny lists. Unix sockets are blocked by default. It is a beta research preview whose APIs and config may change. It is a candidate dependency or design template for Rylow's macOS and Linux sandbox.

**Evidence:** Verified from the README on 2026-11-15: 'srt uses native OS sandboxing primitives (sandbox-exec on macOS, bubblewrap on Linux) and proxy-based network filtering', 'By default, all network access is denied', and an Apache-2.0 license badge. It is at roughly v0.0.7x, so it changes quickly.

**Sources:** https://github.com/anthropic-experimental/sandbox-runtime (redirects to anthropics/sandbox-runtime)

### P2-F12 — confidence: medium · vote 3-0

srt's Windows support is alpha and uses a bundled srt-win.exe. The process runs under a dedicated srt-sandbox local user account. A Windows Filtering Platform (WFP) egress fence, keyed on that account's SID at ALE_AUTH_CONNECT_V4/V6, controls network access. The process also gets a write-restricted token and explicit ACEs on the configured allow and deny paths. Setup needs a one-time elevated 'npx @anthropic-ai/sandbox-runtime windows-install' (one UAC prompt per machine, repeated after upgrades). It creates the account, with its password DPAPI-encrypted in HKLM, plus a group and machine-wide WFP filters. Known limitation: Schannel/OS TLS fails inside the sandbox (System32 curl, Invoke-WebRequest, .NET HttpClient, winget). Gemini CLI's Windows approach is different: it uses icacls to set a Low Mandatory Level.

**Evidence:** README text: 'Runs the sandboxed process under a dedicated srt-sandbox local user account, with a Windows Filtering Platform egress fence keyed on that account's SID, a write-restricted token, and explicit ACEs.' Rated medium because it is alpha, comes from a single repo and changes fast.

**Sources:** https://github.com/anthropic-experimental/sandbox-runtime; https://geminicli.com/docs/cli/sandbox/

### P2-F13 — confidence: high · vote 3-0

Gemini CLI offers these sandbox backends: macOS Seatbelt (sandbox-exec), Docker or Podman, a Windows-native sandbox (icacls Low Mandatory Level), gVisor/runsc on Linux (must be named explicitly) and experimental LXC/LXD. Sandboxing is enabled, in order of precedence, by -s/--sandbox, by GEMINI_SANDBOX=true|docker|podman|sandbox-exec|runsc|lxc, or by tools.sandbox: true in settings.json. The docs don't say whether it is on by default. On macOS the default profile, permissive-open, starts from (deny default). It allows all reads, limits writes to the project directory plus temp, cache, ~/.npm, ~/.cache and included directories, allows all outbound network, and explicitly denies container-runtime sockets and credential/.env files. SEATBELT_PROFILE picks one of six profiles: permissive, restrictive or strict, each in an -open or -proxied variant. Gemini CLI itself was replaced by Antigravity CLI on June 18, 2026, so treat it as a legacy reference whose .sb profiles are useful as design templates.

**Evidence:** The docs page and the profile source on main agree. Older versions of the profile were (allow default), so pre-2026 sources are out of date.

**Sources:** https://geminicli.com/docs/cli/sandbox/; https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/sandbox.md; google-gemini/gemini-cli packages/cli/src/utils/sandbox-macos-permissive-open.sb


**Pass 2 synthesizer caveats:** Coverage gaps: only 23 claims survived, and they cover MCP, ACP, Skills and sandboxing only. Nothing verified survived for: the official @modelcontextprotocol TypeScript SDK (package, version, Node requirement); LSP integration; GitHub/Vercel MCP vs REST; web search APIs; Node keychain options (keytar, @napi-rs/keyring); prompt-injection defenses, path jailing and Node --permission; Cline, OpenHands, Claw Code, Hermes Agent and OpenCode permission config; any of the providers in angle 4 (xAI, Mistral, Qwen, Kimi, Z.ai, Groq, OpenRouter, Bedrock, Ollama and others); and all of angle 5 (Ink, Ratatui, color/OSC detection, npm bin shims, trusted publishing, Node LTS, Bun on Windows). The blueprint must not use unverified facts for those areas. Time sensitivity: MCP 2026-07-28 was released only recently, and its changelog still calls itself 'this draft' in one place. SDK support for stateless mode, MRTR and CIMD may lag the spec. The ACP SDK API (builder vs older connection classes), Codex sandbox details (whose docs moved to learn.chatgpt.com), and srt (beta, Windows alpha) all change fast and should be pinned or re-checked before implementation. Refuted claims: the ACP SDK package/license/version claim failed 0-3 even though another verifier saw @agentclientprotocol/sdk@2.7.0 Apache-2.0 on npm, so check this directly. The claim describing Codex's per-OS mechanisms (Windows 'MXC' backend, Landlock only as an alias) failed 1-2, so Codex's Windows sandbox design remains unverified. Gemini CLI has been superseded by the closed-source Antigravity CLI, so it is a historical reference only. The Skills spec relies on a single canonical source, and how individual agents implement allowed-tools varies.

**Pass 2 open questions:**
- What do current releases of the official MCP TypeScript SDK and the ACP SDK (@agentclientprotocol/sdk) support, including stateless 2026-07-28 mode, MRTR, CIMD, and their Node version requirements and licenses? The ACP package metadata claim was refuted, so it needs direct npm verification.
- How does Codex CLI sandbox on Windows today (the backend called 'MXC' vs the elevated/unelevated fallbacks), and is srt's Windows alpha (one UAC install, TLS broken inside the sandbox) workable for a cross-platform npm CLI, or should Rylow ship approval-only mode on Windows?
- Which Node OS keychain library is maintained in Nov 2026 (keytar vs @napi-rs/keyring), and what fallback should headless Linux use? No claims on this survived.
- Which TUI library, npm distribution facts (Ink version and Node minimum, bin shims on Windows, npm trusted publishing via OIDC, Node LTS lines in Nov 2026, Bun on Windows) and provider facts (base URLs, free tiers, coding-plan terms for third-party tools) hold up when checked against primary sources? None of these survived this pass.


---

## Refuted claims (do NOT rely on these)

- **P1, vote 1-2 (refute majority)** — OpenCode has two built-in primary agents that the user switches between with the Tab key. 'build' is a full-access default. 'plan' is read-only: it denies file edits by default and asks permission before running bash commands. This is a mode-based permission model.  
  Source: https://github.com/anomalyco/opencode
- **P1, vote 0-3 (refute majority)** — Hermes runs multiple tool calls concurrently with a ThreadPoolExecutor. Tools marked interactive (e.g., clarify) force sequential execution, and results are reinserted in the original tool-call order whatever order they complete in. Iterations are limited by an IterationBudget, default 500 (agent.max_turns); subagents get independent budgets capped at delegation.max_iterations (default 50).  
  Source: https://hermes-agent.nousresearch.com/docs/developer-guide/agent-loop
- **P1, vote 1-2 (refute majority)** — Context compression starts as a preflight check above 50% of the context window, and gateway auto-compression runs at 85% between turns. It flushes memory first, summarizes the middle turns, keeps the last N messages (compression.protect_last_n, default 20), and never splits tool call/result pairs. Each compression creates a child session with a new lineage ID. The ContextEngine ABC is pluggable, and the default compressor uses lossy summarization.  
  Source: https://hermes-agent.nousresearch.com/docs/developer-guide/agent-loop
- **P2, vote 0-3 (refute majority)** — The official TypeScript library for the Agent Client Protocol is published on npm as @agentclientprotocol/sdk under the Apache-2.0 license. The package.json on main showed version 2.7.0 as of Nov 2026. This is a fast-changing fact, and the repo page shows no tagged releases.  
  Source: https://github.com/agentclientprotocol/typescript-sdk
- **P2, vote 1-2 (refute majority)** — Codex CLI uses platform-native sandboxing per OS: Seatbelt (sandbox-exec with a per-mode profile) on macOS; bubblewrap (bwrap) plus seccomp by default on Linux/WSL2; a native Windows sandbox under PowerShell. The Windows backend is listed as 'MXC', with 'elevated' and 'unelevated' kept as legacy fallbacks. Landlock appears only as a 'codex sandbox landlock' command alias, not as the default mechanism. Fast-changing.  
  Source: https://developers.openai.com/codex/concepts/sandboxing

### Notes on the refutations
- **OpenCode Tab-switching build/plan claim (P1):** a later 📄 extraction from `opencode.ai/v2/docs/permissions/` describes V2 built-in agents `build`, `plan`, `explore`, `title`, `summary` with rule-based permissions. The refuted version was probably out of date (v1 wording). See research/AGENT_A_REFERENCE_PROJECTS.md.
- **ACP SDK package claim (P2):** the parent session checked the npm registry directly on 2026-11-15 and found `@agentclientprotocol/sdk` version `2.7.0`, license `Apache-2.0`, with no engines field (🔎). The verifiers most likely refuted it because the GitHub repo page shows no tagged releases. Treat the npm registry check as authoritative for package metadata.
- **Codex per-OS mechanism claim (P2):** the Windows backend details ('MXC', elevated/unelevated) remain unverified. The Linux bubblewrap move (0.115) *was* verified separately (P2-F10).
