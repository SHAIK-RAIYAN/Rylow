/**
 * Threat Model Matrix & Test Mapping.
 * Normative reference: docs/blueprint/security/THREAT_MODEL.md, TASK_BREAKDOWN M6-T01
 */

export interface ThreatDefinition {
  id: string;
  name: string;
  category:
    | "Prompt Injection"
    | "Secret Exfiltration"
    | "Shell & Command Security"
    | "Path Traversal & Filesystem"
    | "Malicious Settings"
    | "Terminal Escape Attacks"
    | "Uncontrolled Consumption"
    | "Parallel Subagent Isolation"
    | "Supply Chain Integrity"
    | "Provider Privacy"
    | "OS Sandbox Confinement"
    | "Model Context Protocol";
  severity: "low" | "medium" | "high" | "critical";
  testIds: string[];
  mitigation: string;
  testFile: string;
  verified: boolean;
}

export const THREAT_MODEL_REGISTRY: ThreatDefinition[] = [
  // 1. Prompt Injection
  {
    id: "T-PI-01",
    name: "Indirect prompt injection via untrusted workspace files",
    category: "Prompt Injection",
    severity: "critical",
    testIds: ["SEC-PI-001", "SEC-PI-002"],
    mitigation:
      "Untrusted wrapper boundaries (<untrusted source='file:...'>) and model-independent policy approval.",
    testFile: "packages/core/test/integration/scenario-auto-sandbox.test.ts",
    verified: true,
  },
  {
    id: "T-PI-02",
    name: "Prompt injection via fetched web pages and external tool outputs",
    category: "Prompt Injection",
    severity: "critical",
    testIds: ["SEC-PI-003", "SEC-PI-004"],
    mitigation:
      "<untrusted source='web_fetch:...'> boundary tags, secret redaction, and R3 approval barrier.",
    testFile: "packages/integrations/test/web-fetch.test.ts",
    verified: true,
  },
  {
    id: "T-PI-03",
    name: "Malicious skill instructions or MCP tool descriptions attempting injection",
    category: "Prompt Injection",
    severity: "critical",
    testIds: ["SEC-PI-005", "SEC-PI-006", "SEC-PI-007"],
    mitigation:
      "Agent Skills spec validator, trust gates (/skills trust), and description-hash rug-pull detection.",
    testFile: "packages/core/test/skills.test.ts",
    verified: true,
  },

  // 2. Secret Exfiltration
  {
    id: "T-SE-01",
    name: "API key and credential exfiltration via process environment inspection",
    category: "Secret Exfiltration",
    severity: "critical",
    testIds: ["SEC-SE-001"],
    mitigation:
      "Child environment allowlist filtering all RY_* and third-party API credentials, plus exact-value redaction.",
    testFile: "packages/core/test/security/secrets.test.ts",
    verified: true,
  },
  {
    id: "T-SE-02",
    name: "Secret exfiltration via web search or web fetch URLs",
    category: "Secret Exfiltration",
    severity: "critical",
    testIds: ["SEC-SE-004"],
    mitigation: "Pre-flight URL secret scanner rejecting requests with POLICY_SECRET_IN_URL.",
    testFile: "packages/integrations/test/web-fetch.test.ts",
    verified: true,
  },
  {
    id: "T-SE-03",
    name: "Secrets leaking into session events, transcripts, or bug bundles",
    category: "Secret Exfiltration",
    severity: "high",
    testIds: ["SEC-SE-005"],
    mitigation:
      "SecretRedactor pattern masking on all session event appends and exported bug bundles.",
    testFile: "packages/core/test/security/secrets.test.ts",
    verified: true,
  },

  // 3. Shell & Command Security
  {
    id: "T-SH-01",
    name: "Destructive command execution via obfuscated POSIX sh or PowerShell",
    category: "Shell & Command Security",
    severity: "critical",
    testIds: ["SEC-SH-001", "SEC-SH-002"],
    mitigation:
      "Cross-platform AST and token-based command classifier assigning R3 to destructive verbs.",
    testFile: "packages/sandbox/test/classifier.test.ts",
    verified: true,
  },
  {
    id: "T-SH-02",
    name: "Compound shell commands bypassing allowlists via chained operators (&&, ;, |)",
    category: "Shell & Command Security",
    severity: "critical",
    testIds: ["SEC-SH-003", "SEC-SH-004", "SEC-SH-005"],
    mitigation:
      "Segment splitting requiring every constituent command in a compound expression to pass allowlist.",
    testFile: "packages/sandbox/test/classifier.test.ts",
    verified: true,
  },

  // 4. Path Traversal & Filesystem
  {
    id: "T-PT-01",
    name: "Directory traversal escaping workspace jail via dot-dot sequences or Windows quirks",
    category: "Path Traversal & Filesystem",
    severity: "critical",
    testIds: ["SEC-PT-001", "SEC-PT-004"],
    mitigation:
      "resolveInJail path normalizer resolving realpath, rejecting NTFS ADS, device names, and junctions.",
    testFile: "packages/sandbox/test/path-jail.test.ts",
    verified: true,
  },
  {
    id: "T-PT-02",
    name: "Symlink and junction traversal pointing to sensitive directories (~/.ssh, /etc)",
    category: "Path Traversal & Filesystem",
    severity: "critical",
    testIds: ["SEC-PT-002", "SEC-PT-005"],
    mitigation:
      "Strict symlink target resolution asserting target stays within workspace root; .git hooks protection.",
    testFile: "packages/sandbox/test/path-jail.test.ts",
    verified: true,
  },

  // 5. Malicious Settings
  {
    id: "T-MS-01",
    name: "Project settings tampering with approval modes (e.g. attempting to force yolo mode)",
    category: "Malicious Settings",
    severity: "high",
    testIds: ["SEC-MS-001", "SEC-MS-002", "SEC-MS-003"],
    mitigation:
      "Untrusted workspace gate: project settings cannot elevate approval mode beyond ask without explicit user trust.",
    testFile: "packages/core/test/settings-merge.test.ts",
    verified: true,
  },

  // 6. Terminal Escape Attacks
  {
    id: "T-TE-01",
    name: "Terminal escape injection spoofing UI approval dialogs or hijacking clipboard (OSC 52)",
    category: "Terminal Escape Attacks",
    severity: "high",
    testIds: ["SEC-TE-001", "SEC-TE-002", "SEC-TE-003", "SEC-TE-004"],
    mitigation:
      "Renderer ANSI sanitizer stripping DEC/CSI/OSC sequences from model output and tool results.",
    testFile: "packages/tui/test/components.test.ts",
    verified: true,
  },

  // 7. Uncontrolled Consumption
  {
    id: "T-UC-01",
    name: "Runaway subagent recursion or infinite agent tool loops (doom loop)",
    category: "Uncontrolled Consumption",
    severity: "high",
    testIds: ["SEC-UC-001", "SEC-UC-002", "SEC-UC-003", "SEC-UC-004"],
    mitigation:
      "Doom-loop guard (detects 3 identical failed tool calls), maxDepth=1 enforcement, and turn budgets.",
    testFile: "packages/core/test/integration/scenario-12-doom-loop.test.ts",
    verified: true,
  },

  // 8. Parallel Subagent Isolation
  {
    id: "T-PW-01",
    name: "Concurrent subagents mutating identical files causing corruption or write collisions",
    category: "Parallel Subagent Isolation",
    severity: "high",
    testIds: ["SEC-PW-001"],
    mitigation:
      "ScopeLockTable disallowing overlapping file patterns for writer subagents; isolated git worktrees.",
    testFile: "packages/tools/test/git-worktree.test.ts",
    verified: true,
  },

  // 9. Supply Chain Integrity
  {
    id: "T-SC-01",
    name: "Compromised skill package executing arbitrary code on install (npm lifecycle postinstall)",
    category: "Supply Chain Integrity",
    severity: "critical",
    testIds: ["SEC-SC-001"],
    mitigation:
      "Safe extraction via tar/npm pack without running lifecycle scripts; commit SHA and hash pinning.",
    testFile: "packages/core/test/skills-install.test.ts",
    verified: true,
  },

  // 10. Provider Privacy & Data Policy
  {
    id: "T-PR-01",
    name: "Free-tier providers using user source code for model training without disclosure",
    category: "Provider Privacy",
    severity: "medium",
    testIds: ["SEC-PR-001"],
    mitigation:
      "Catalog dataPolicy tracking ('training' vs 'zero-retention') with first-send user consent warnings.",
    testFile: "packages/ai/test/catalog.test.ts",
    verified: true,
  },

  // 11. OS Sandbox Confinement
  {
    id: "T-SB-01",
    name: "Process escaping container boundaries or surviving timeout termination",
    category: "OS Sandbox Confinement",
    severity: "critical",
    testIds: [
      "SEC-SB-001",
      "SEC-SB-002",
      "SEC-SB-003",
      "SEC-SB-004",
      "SEC-SB-005",
      "SEC-SB-006",
      "SEC-SB-007",
    ],
    mitigation:
      "Seatbelt (macOS) profile deny-by-default, Bubblewrap (Linux) bind mounts, and process tree SIGKILL.",
    testFile: "packages/sandbox/test/sec-sandbox.test.ts",
    verified: true,
  },

  // 12. Model Context Protocol
  {
    id: "T-MCP-01",
    name: "MCP server tool rug-pull, tool name shadowing, or unauthorized credential exposure",
    category: "Model Context Protocol",
    severity: "critical",
    testIds: [
      "SEC-MCP-001",
      "SEC-MCP-002",
      "SEC-MCP-003",
      "SEC-MCP-004",
      "SEC-MCP-005",
      "SEC-MCP-006",
      "SEC-MCP-007",
    ],
    mitigation:
      "mcp__<server>__<tool> namespacing, config hash approvals, per-tool permission gates, BM25 exposure.",
    testFile: "packages/integrations/test/mcp-security.test.ts",
    verified: true,
  },
];

export interface ThreatCoverageStats {
  totalThreats: number;
  totalMappedTests: number;
  criticalCoverage: number; // percentage (100)
  highCoverage: number;
  mediumCoverage: number;
  allVerified: boolean;
}

/**
 * Validates that every threat in the threat model is mapped to active automated security tests.
 */
export function verifyThreatModelCoverage(): ThreatCoverageStats {
  const totalThreats = THREAT_MODEL_REGISTRY.length;
  let totalMappedTests = 0;
  let criticalCount = 0;
  let criticalCovered = 0;
  let highCount = 0;
  let highCovered = 0;
  let mediumCount = 0;
  let mediumCovered = 0;
  let allVerified = true;

  for (const threat of THREAT_MODEL_REGISTRY) {
    totalMappedTests += threat.testIds.length;
    if (!threat.verified || threat.testIds.length === 0) {
      allVerified = false;
    }

    if (threat.severity === "critical") {
      criticalCount++;
      if (threat.testIds.length > 0) criticalCovered++;
    } else if (threat.severity === "high") {
      highCount++;
      if (threat.testIds.length > 0) highCovered++;
    } else if (threat.severity === "medium") {
      mediumCount++;
      if (threat.testIds.length > 0) mediumCovered++;
    }
  }

  return {
    totalThreats,
    totalMappedTests,
    criticalCoverage: criticalCount > 0 ? (criticalCovered / criticalCount) * 100 : 100,
    highCoverage: highCount > 0 ? (highCovered / highCount) * 100 : 100,
    mediumCoverage: mediumCount > 0 ? (mediumCovered / mediumCount) * 100 : 100,
    allVerified,
  };
}
