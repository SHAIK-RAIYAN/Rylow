/**
 * Windows Sandbox Backend Evaluation & Architecture Decision (M6-T02 / GAP-G2)
 *
 * Formal evaluation of sandbox confinement mechanisms on Windows:
 * 1. srt-windows (Anthropic @anthropic-ai/sandbox-runtime alpha)
 * 2. docker-desktop / podman (container isolation)
 * 3. wsl2 (Linux bubblewrap inside WSL2)
 * 4. icacls-low-il (Low Mandatory Integrity Level)
 * 5. approval-gated-none (strict path jail + approval barriers - SELECTED DEFAULT)
 */

export interface WindowsSandboxBackendOption {
  id: "srt-windows" | "docker-desktop" | "wsl2" | "icacls-low-il" | "approval-gated-none";
  name: string;
  status: "alpha" | "opt-in" | "recommended-alternative" | "rejected" | "selected-default";
  isolationLevel:
    | "process-token"
    | "container-vm"
    | "kernel-namespaces"
    | "mic-labels"
    | "policy-approval-gate";
  requiresElevation: boolean;
  tlsImpact: "breaks-schannel" | "none";
  filePersistence: "pollutes-ntfs-labels" | "none";
  startupLatencyMs: number;
  tradeoffs: {
    pros: string[];
    cons: string[];
  };
  verdict: string;
}

export const WINDOWS_SANDBOX_EVALUATION: readonly WindowsSandboxBackendOption[] = [
  {
    id: "srt-windows",
    name: "Anthropic sandbox-runtime (srt-win.exe)",
    status: "alpha",
    isolationLevel: "process-token",
    requiresElevation: true,
    tlsImpact: "breaks-schannel",
    filePersistence: "none",
    startupLatencyMs: 80,
    tradeoffs: {
      pros: [
        "Lightweight process token isolation without VM overhead",
        "WFP (Windows Filtering Platform) egress network fencing",
      ],
      cons: [
        "Requires machine-wide Administrator UAC elevation to install dedicated srt-sandbox local user",
        "Breaks Schannel/OS TLS inside sandbox (disrupts curl.exe, Invoke-WebRequest, .NET HttpClient, and winget)",
        "Frequent permission desynchronization on Windows upgrades",
      ],
    },
    verdict:
      "Rejected as default. Unacceptable UX due to UAC prompts and broken TLS inside sandbox.",
  },
  {
    id: "docker-desktop",
    name: "Container Backend (Docker Desktop / Podman)",
    status: "opt-in",
    isolationLevel: "container-vm",
    requiresElevation: false,
    tlsImpact: "none",
    filePersistence: "none",
    startupLatencyMs: 1800,
    tradeoffs: {
      pros: [
        "Strong container and VM hypervisor security boundaries",
        "Clean filesystem and network namespaces",
      ],
      cons: [
        "Requires Docker Desktop or Podman installed, running, and configured",
        "Heavy per-command container startup latency (1.5s - 3s)",
        "Host-guest filesystem translation complexity (C:\\ paths vs /workspace)",
      ],
    },
    verdict:
      "Supported as opt-in backend for high-risk automation, but too heavy for the default interactive CLI experience.",
  },
  {
    id: "wsl2",
    name: "Windows Subsystem for Linux (WSL2 with Bubblewrap)",
    status: "recommended-alternative",
    isolationLevel: "kernel-namespaces",
    requiresElevation: false,
    tlsImpact: "none",
    filePersistence: "none",
    startupLatencyMs: 20,
    tradeoffs: {
      pros: [
        "True Linux kernel namespace and seccomp sandboxing via Bubblewrap",
        "Full parity with Linux security posture",
      ],
      cons: [
        "DrvFs 9P performance overhead when accessing host Windows files (/mnt/c)",
        "Separated from native Windows development toolchains (MSBuild, VS)",
      ],
    },
    verdict:
      "Strongly recommended alternative. Users needing hard OS sandboxing on Windows are advised to run Rylow inside WSL2.",
  },
  {
    id: "icacls-low-il",
    name: "Mandatory Integrity Control (icacls /setintegritylevel Low)",
    status: "rejected",
    isolationLevel: "mic-labels",
    requiresElevation: false,
    tlsImpact: "none",
    filePersistence: "pollutes-ntfs-labels",
    startupLatencyMs: 15,
    tradeoffs: {
      pros: ["Native Win32 security mechanism without external daemons"],
      cons: [
        "Low-IL labels persist permanently on workspace files after session exit or unexpected crash",
        "Leaves repository files unreadable or unmodifiable by normal user processes",
      ],
    },
    verdict:
      "Rejected completely. Mutating persistent NTFS filesystem metadata damages user workspaces.",
  },
  {
    id: "approval-gated-none",
    name: "Approval-Gated Passthrough with Path Jail (NoneSandboxProvider)",
    status: "selected-default",
    isolationLevel: "policy-approval-gate",
    requiresElevation: false,
    tlsImpact: "none",
    filePersistence: "none",
    startupLatencyMs: 0,
    tradeoffs: {
      pros: [
        "Zero dependencies, zero elevation, zero TLS disruption",
        "Strict path jail blocks directory traversal, NTFS ADS streams, and Windows device names",
        "Command risk classifier identifies dangerous commands across PowerShell and cmd",
        "In auto mode, absence of OS sandbox automatically downgrades R2 commands to require interactive user approval (ask)",
        "Transparent, honest security posture without false guarantees",
      ],
      cons: [
        "No OS-level kernel sandbox boundary to contain misbehaving child binaries that pass approval",
      ],
    },
    verdict:
      "Selected default for native Windows. Combines in-process path jail, command classification, and mandatory approval barriers.",
  },
];

/**
 * Returns the recommended Windows sandbox configuration and diagnostic details.
 */
export function evaluateWindowsSandboxBackend(preferred?: string): {
  selected: WindowsSandboxBackendOption;
  recommendation: string;
  isApprovalGated: boolean;
} {
  const match = WINDOWS_SANDBOX_EVALUATION.find((o) => o.id === preferred);
  if (match && (match.status === "opt-in" || match.status === "selected-default")) {
    return {
      selected: match,
      recommendation: match.verdict,
      isApprovalGated: match.id === "approval-gated-none",
    };
  }

  const defaultOption = WINDOWS_SANDBOX_EVALUATION.find((o) => o.status === "selected-default");
  if (!defaultOption) {
    throw new Error("Default Windows sandbox option not configured in WINDOWS_SANDBOX_EVALUATION");
  }
  return {
    selected: defaultOption,
    recommendation:
      "Windows native execution operates in approval-gated mode (R1-R3 prompt for user approval). For hardware/kernel sandboxing on Windows, run Rylow inside WSL2 with bubblewrap.",
    isApprovalGated: true,
  };
}
