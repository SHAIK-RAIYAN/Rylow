# Developer Workflow & Testing Strategy — Rylow

Standards for local development, test architecture, mock providers, and quality controls.

---

## 1. Environment & Setup

- **Supported Runtime:** Node.js ≥ 22.19.0 (Node 24 LTS recommended; `.nvmrc`).
- **PackageManager:** npm workspaces (no pnpm/yarn required).
- **Core Commands:**
  ```powershell
  npm ci                       # Clean install
  npm run build                # Bundle CLI via tsdown
  npm test                     # Run all vitest suites offline
  npm run lint                 # Check formatting and lint with Biome
  npm run typecheck            # TypeScript compiler check (tsc -b)
  npm run test:golden          # TUI golden frame tests (@xterm/headless)
  npm run check:deps           # Verify package dependency direction
  ```

---

## 2. Testing Principles

1. **Offline by Default:** Tests must never make outbound network calls. `vitest.setup.ts` installs an outbound request guard throwing `NETWORK_IN_TEST` if any non-loopback network call is attempted.
2. **Determinism:** Tests utilize `@rylow/testkit/clock` for fake time, seeded ULID generator, and fixed terminal geometries (80×24, 120×40).
3. **No Mocking the Unit Under Test:** Integration tests use real filesystem temp directories, real git commands, and real child processes. Only the remote LLM and external networks are mocked.
4. **Mock Provider (`mock/scripted`):** Drives complete end-to-end sessions using YAML scenarios (`packages/testkit/scenarios/*.yaml`).
5. **Golden Frame Snapshots:** TUI screens rendered to `@xterm/headless` instances and compared against golden serialized buffers across 4 color modes (truecolor, 256, 16, none).

---

## 3. Windows 11 First-Class Rules

- Always test with spaces in paths and Windows drive letters (`C:\...`).
- Normalize file paths case-insensitively when evaluating jail containment on `win32`.
- Directory junctions used where symlink privileges are absent.
- Child process execution must handle `.cmd` and `.bat` shims without setting `shell: true`.
- Environment variable allowlist matches case-insensitively on Windows.

---

## 4. Session Reporting Format

Every implementation task ends with a report:
```markdown
## Session report — <date> — <task ID>
**Files changed:** <list with one-line purpose each>
**Commands executed:** <exact commands run in order>
**Test results:** <paste real summary lines: passed/failed counts, lint, typecheck>
**Not verified:** <anything not run and why>
**Decisions made:** <links to DECISIONS.md entries>
**Remaining risks / known issues:** <links to KNOWN_ISSUES.md>
**Next task:** <ID + one-line plan>
```
