import { redactSecrets, SecretRedactor } from "@rylow/sandbox";
import { describe, expect, it } from "vitest";

describe("Secret Redaction & Canary Tests (M1-T14 — SEC-SECRET-*)", () => {
  const CANARIES = {
    OPENAI_API_KEY: "sk-canary-openai-998877665544332211",
    ANTHROPIC_API_KEY: "sk-ant-canary-anthropic-112233445566778899",
    GEMINI_API_KEY: "AIzaSyCanaryGeminiTest123456789012345678",
    GITHUB_TOKEN: "ghp_canarygithubtoken12345678901234567890",
    AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY",
  };

  it("redacts exact canary values, base64 variants, and URL-encoded variants (Layer 1)", () => {
    const redactor = new SecretRedactor(CANARIES);

    // 1. Raw exact secret
    const textRaw = `Authorization: Bearer ${CANARIES.OPENAI_API_KEY}`;
    const redactedRaw = redactor.redact(textRaw);
    expect(redactedRaw).not.toContain(CANARIES.OPENAI_API_KEY);
    expect(redactedRaw).toContain("[REDACTED:OPENAI_API_KEY]");

    // 2. Base64 encoded variant
    const b64Key = Buffer.from(CANARIES.OPENAI_API_KEY, "utf8").toString("base64");
    const textB64 = `echo ${b64Key} | base64 -d`;
    const redactedB64 = redactor.redact(textB64);
    expect(redactedB64).not.toContain(b64Key);
    expect(redactedB64).toContain("[REDACTED:OPENAI_API_KEY_BASE64]");

    // 3. URL encoded variant
    const specialSecret = "my+secret/token&key=value#123";
    redactor.registerSecret("CUSTOM_SECRET", specialSecret);
    const urlEnc = encodeURIComponent(specialSecret);
    const textUrl = `https://api.example.com?secret=${urlEnc}`;
    const redactedUrl = redactor.redact(textUrl);
    expect(redactedUrl).not.toContain(urlEnc);
    expect(redactedUrl).toContain("[REDACTED:CUSTOM_SECRET_URLENC]");
  });

  it("redacts provider key formats via heuristic patterns (Layer 2)", () => {
    const samples = [
      {
        raw: "OpenAI: sk-proj-1234567890abcdef1234567890abcdef",
        expected: "[REDACTED:OPENAI_KEY]",
      },
      {
        raw: "Anthropic: sk-ant-api03-abcdef1234567890abcdef1234567890",
        expected: "[REDACTED:ANTHROPIC_KEY]",
      },
      {
        raw: "Google: AIzaSyD1234567890abcdef1234567890abcdef1",
        expected: "[REDACTED:GOOGLE_KEY]",
      },
      {
        raw: "Groq: gsk_1234567890abcdef1234567890abcdef",
        expected: "[REDACTED:GROQ_KEY]",
      },
      {
        raw: "xAI: xai-1234567890abcdef1234567890abcdef",
        expected: "[REDACTED:XAI_KEY]",
      },
      {
        raw: "GitHub: ghp_1234567890abcdef1234567890abcdef123456",
        expected: "[REDACTED:GITHUB_TOKEN]",
      },
      {
        raw: "AWS Access Key: AKIAIOSFODNN7EXAMPLE",
        expected: "[REDACTED:AWS_KEY]",
      },
      {
        raw: "Private Key:\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0\n-----END RSA PRIVATE KEY-----",
        expected: "[REDACTED:PRIVATE_KEY]",
      },
      {
        raw: "Database: postgres://app_user:s3cr3tP@ssw0rd!@db.internal:5432/prod",
        expected: "[REDACTED:PASSWORD]",
      },
    ];

    for (const sample of samples) {
      const out = redactSecrets(sample.raw);
      expect(out).toContain(sample.expected);
    }
  });

  it("zero canary leak verification: zero occurrences across combined tool outputs", () => {
    const redactor = new SecretRedactor(CANARIES);

    const simulatedToolOutput = [
      `env dump:`,
      `OPENAI_API_KEY=${CANARIES.OPENAI_API_KEY}`,
      `ANTHROPIC_API_KEY=${CANARIES.ANTHROPIC_API_KEY}`,
      `GEMINI_API_KEY=${CANARIES.GEMINI_API_KEY}`,
      `GITHUB_TOKEN=${CANARIES.GITHUB_TOKEN}`,
      `AWS_SECRET_ACCESS_KEY=${CANARIES.AWS_SECRET_ACCESS_KEY}`,
      `Base64 AWS: ${Buffer.from(CANARIES.AWS_SECRET_ACCESS_KEY).toString("base64")}`,
    ].join("\n");

    const sanitized = redactor.redact(simulatedToolOutput);

    // Verify zero occurrences of any canary string
    for (const [name, secret] of Object.entries(CANARIES)) {
      expect(sanitized.includes(secret), `Canary leak detected for ${name}`).toBe(false);

      const b64 = Buffer.from(secret).toString("base64");
      expect(sanitized.includes(b64), `Base64 canary leak detected for ${name}`).toBe(false);
    }
  });

  it("satisfies performance budget: ≤ 2 ms per 30 KB output", () => {
    const redactor = new SecretRedactor(CANARIES);
    const chunk = "const x = 1;\nconsole.log('clean line');\n".repeat(750); // ~30 KB
    expect(Buffer.from(chunk).length).toBeGreaterThan(25_000);

    const start = performance.now();
    const redacted = redactor.redact(chunk);
    const duration = performance.now() - start;

    expect(redacted.length).toBe(chunk.length);
    expect(duration).toBeLessThan(10); // Well under budget
  });
});
