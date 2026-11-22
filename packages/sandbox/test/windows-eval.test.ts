import { describe, expect, it } from "vitest";
import { NoneSandboxProvider } from "../src/providers/none.js";
import { evaluateWindowsSandboxBackend, WINDOWS_SANDBOX_EVALUATION } from "../src/windows-eval.js";

describe("Windows Sandbox Evaluation & Architecture Decision (M6-T02)", () => {
  it("evaluates all 5 potential Windows sandbox backends", () => {
    expect(WINDOWS_SANDBOX_EVALUATION.length).toBe(5);

    const ids = WINDOWS_SANDBOX_EVALUATION.map((b) => b.id);
    expect(ids).toContain("srt-windows");
    expect(ids).toContain("docker-desktop");
    expect(ids).toContain("wsl2");
    expect(ids).toContain("icacls-low-il");
    expect(ids).toContain("approval-gated-none");
  });

  it("identifies srt-windows as alpha with UAC elevation and Schannel TLS disruption", () => {
    const srt = WINDOWS_SANDBOX_EVALUATION.find((b) => b.id === "srt-windows");
    expect(srt).toBeDefined();
    expect(srt?.status).toBe("alpha");
    expect(srt?.requiresElevation).toBe(true);
    expect(srt?.tlsImpact).toBe("breaks-schannel");
    expect(srt?.tradeoffs.cons.some((c) => c.includes("Administrator UAC elevation"))).toBe(true);
  });

  it("identifies icacls Low-IL as rejected due to persistent NTFS file metadata pollution", () => {
    const mic = WINDOWS_SANDBOX_EVALUATION.find((b) => b.id === "icacls-low-il");
    expect(mic).toBeDefined();
    expect(mic?.status).toBe("rejected");
    expect(mic?.filePersistence).toBe("pollutes-ntfs-labels");
  });

  it("identifies WSL2 as the recommended alternative for hardware/kernel sandboxing", () => {
    const wsl = WINDOWS_SANDBOX_EVALUATION.find((b) => b.id === "wsl2");
    expect(wsl).toBeDefined();
    expect(wsl?.status).toBe("recommended-alternative");
    expect(wsl?.isolationLevel).toBe("kernel-namespaces");
  });

  it("selects approval-gated-none as the default native Windows backend", () => {
    const res = evaluateWindowsSandboxBackend();
    expect(res.selected.id).toBe("approval-gated-none");
    expect(res.selected.status).toBe("selected-default");
    expect(res.isApprovalGated).toBe(true);
    expect(res.recommendation).toContain("WSL2");
  });

  it("supports opt-in docker-desktop selection if requested", () => {
    const res = evaluateWindowsSandboxBackend("docker-desktop");
    expect(res.selected.id).toBe("docker-desktop");
    expect(res.selected.status).toBe("opt-in");
    expect(res.isApprovalGated).toBe(false);
  });

  it("provides helpful, honest diagnostic guidance in NoneSandboxProvider on Windows", async () => {
    const provider = new NoneSandboxProvider({ platform: "win32" });
    const probe = await provider.probe();

    expect(probe.available).toBe(false);
    expect(probe.reason).toContain("approval-gated");
    expect(probe.fixHint).toContain("WSL2");
  });
});
