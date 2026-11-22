---
name: docs-sync
description: Synchronizes documentation with codebase changes and detects documentation drift when public API signatures, CLI commands, tools, or exported interfaces are modified.
license: Apache-2.0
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
1. `docs/blueprint/README.md` (blueprint documentation structure)
2. `docs/blueprint/CANONICAL_SPEC.md` (normative naming for commands, tools, settings)
3. `docs/blueprint/PRODUCT_REQUIREMENTS.md` §I11 (documentation sync requirement)

## Workflow
1. **Detect Public API Changes:**
   - Scan exported signatures in `packages/*/src/index.ts` and public modules.
   - Run `checkDocDrift` to compare exported signatures against references in `docs/` and markdown files.
2. **Flag Signature Drift:**
   - Detect parameters added, removed, or changed.
   - Detect return type changes.
   - Detect renamed or deleted public exports.
3. **Update Documentation:**
   - Update command references in `docs/blueprint/CANONICAL_SPEC.md` and user docs.
   - Update tool definitions in `docs/blueprint/agent/TOOLS.md`.
   - Update setting schemas in `docs/blueprint/product/SETTINGS.md`.
   - Keep examples, types, and parameter tables synchronized with current code.
4. **Verification:**
   - Run automated doc-drift tests to verify zero discrepancies before committing.

## Constraints
- Never leave public API signatures documented with outdated parameters or obsolete return types.
- Report real signature drift with exact symbol names, source files, and lines.
