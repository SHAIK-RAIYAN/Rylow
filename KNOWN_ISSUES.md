# Known Issues — Rylow

Track bugs, flaky tests, blueprint deviations, and temporary workarounds.

---

| Issue ID | Description | Severity | Owner | Target Milestone | Status |
|---|---|---|---|---|---|
| KI-001 | Node.js `node:sqlite` emits experimental warning on process startup; silenced in production/test logs | Low | Core | M1 | Documented / Tracked |
| KI-002 | Windows sandbox falls back to approval-gated mode `off` pending upstream `srt-windows` GA | Low | Sandbox | M2 | Expected behavior per DEC-0005 |
| KI-003 | Terminal stdin cooked mode on Windows/PowerShell bypassed composer keystroke pipeline | High | TUI | M6 | Resolved (PiTuiRenderer sets raw mode and resumes stdin; bordered composer active) |
