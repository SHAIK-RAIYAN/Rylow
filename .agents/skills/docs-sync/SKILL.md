---
name: docs-sync
description: Synchronizes documentation with codebase changes and detects documentation drift when public API signatures, CLI commands, tools, or exported interfaces are modified.
license: AGPL-3.0-only
metadata:
  project: rylow
  blueprint-version: "2026-11-15"
---

# Docs Sync (Rylow)

## When to activate
- Whenever public exported TypeScript functions, types, interfaces, or classes are modified.
- When new tools, CLI commands, slash commands, or settings are added or modified.
- During release checks to ensure documentation accurately reflects public API signatures without drift.

## Read first
1. `guide/` (user guides) and `README.md`: the docs that must match the code
2. `scripts/gen-guide.mjs` and `scripts/guide-render.mjs` (the generator for the tables in `guide/USAGE.md` and `guide/CONFIG.md`)
3. `packages/core/src/docs/drift.ts` (`checkDocDrift`, a signature-drift library)

## Workflow
1. **Detect Public API Changes:**
   - Scan exported signatures in `packages/*/src/index.ts` and public modules.
   - Run `checkDocDrift` (a library in `packages/core/src/docs/drift.ts`, covered by tests with sample inputs but not wired into any script or CI, so call it from a scratch script) to compare exported signatures against references in `guide/` and the markdown files.
2. **Flag Signature Drift:**
   - Detect parameters added, removed, or changed.
   - Detect return type changes.
   - Detect renamed or deleted public exports.
3. **Update Documentation:**
   - Regenerate the guide tables with `npm run gen:guide` (slash commands, CLI commands, settings), then fix hand-written text in `guide/*.md` and `README.md`.
   - Keep the tool list in `README.md` and `guide/SECURITY.md` equal to the tools the registry actually registers.
   - Regenerate `schemas/settings.schema.json` with `npm run gen:schema`.
   - Keep examples, types, and parameter tables synchronized with current code.
4. **Verification:**
   - Run `npm run gen:guide -- --check` and `npx vitest run packages/cli/test/guide-sync.test.ts`; both must pass before committing.

## Constraints
- Never leave public API signatures documented with outdated parameters or obsolete return types.
- Report real signature drift with exact symbol names, source files, and lines.
