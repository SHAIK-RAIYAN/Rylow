/**
 * Two-layer secret redaction engine conforming to SECRETS_PRIVACY_AUDIT §4.
 * Layer 1: Exact-value redaction (raw, base64, url-encoded).
 * Layer 2: Pattern-based heuristic redaction for provider keys, tokens, and certificates.
 */

const SECRET_ENV_REGEX =
  /(_API_KEY|_TOKEN|_SECRET|_SECRET_KEY|_ACCESS_KEY|_PRIVATE_KEY|PASSWORD|_PAT|_CREDENTIALS?)$|^(DATABASE_URL|REDIS_URL|MONGODB_URI|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN)$/i;

export interface SecretPattern {
  name: string;
  regex: RegExp;
  replace: (match: string, ...groups: string[]) => string;
}

export const DEFAULT_PATTERNS: SecretPattern[] = [
  // 1. Private Keys
  {
    name: "PRIVATE_KEY",
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replace: () => "[REDACTED:PRIVATE_KEY]",
  },

  // 1b. A private key block cut off before its END line (truncated output)
  {
    name: "PRIVATE_KEY_PARTIAL",
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/g,
    replace: () => "[REDACTED:PRIVATE_KEY]",
  },
  {
    name: "PGP_KEY",
    regex:
      /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?(?:-----END PGP PRIVATE KEY BLOCK-----|$)/g,
    replace: () => "[REDACTED:PRIVATE_KEY]",
  },

  // 2. Provider API Keys (ordered from specific prefix to generic)
  {
    name: "ANTHROPIC_KEY",
    regex: /\b(sk-ant-[A-Za-z0-9_-]{20,})\b/g,
    replace: () => "[REDACTED:ANTHROPIC_KEY]",
  },
  {
    name: "OPENROUTER_KEY",
    regex: /\b(sk-or-v1-[a-f0-9]{30,})\b/g,
    replace: () => "[REDACTED:OPENROUTER_KEY]",
  },
  {
    name: "OPENAI_KEY",
    regex: /\b(sk-(?!ant-|or-v1-)[A-Za-z0-9_-]{20,})\b/g,
    replace: () => "[REDACTED:OPENAI_KEY]",
  },
  {
    name: "GOOGLE_KEY",
    regex: /\b(AIza[0-9A-Za-z_-]{30,})\b/g,
    replace: () => "[REDACTED:GOOGLE_KEY]",
  },
  {
    name: "GROQ_KEY",
    regex: /\b(gsk_[A-Za-z0-9]{20,})\b/g,
    replace: () => "[REDACTED:GROQ_KEY]",
  },
  {
    name: "XAI_KEY",
    regex: /\b(xai-[A-Za-z0-9]{20,})\b/g,
    replace: () => "[REDACTED:XAI_KEY]",
  },

  // 3. GitHub Tokens
  {
    name: "GITHUB_TOKEN",
    regex: /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/g,
    replace: () => "[REDACTED:GITHUB_TOKEN]",
  },

  // 4. AWS Access Keys
  {
    name: "AWS_KEY",
    regex: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/g,
    replace: () => "[REDACTED:AWS_KEY]",
  },

  // 4b. npm, Slack and Stripe tokens
  {
    name: "NPM_TOKEN",
    regex: /\b(npm_[A-Za-z0-9]{30,})\b/g,
    replace: () => "[REDACTED:NPM_TOKEN]",
  },
  {
    name: "SLACK_TOKEN",
    regex: /\b(xox[abprs]-[A-Za-z0-9-]{10,})\b/g,
    replace: () => "[REDACTED:SLACK_TOKEN]",
  },
  {
    name: "STRIPE_KEY",
    regex: /\b((?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,})\b/g,
    replace: () => "[REDACTED:STRIPE_KEY]",
  },

  // 5. Bearer / Authorization Headers
  {
    name: "BASIC_AUTH",
    regex: /\b(Authorization:\s*Basic\s+)[A-Za-z0-9+/=]{12,}/gi,
    replace: (_match, p1) => `${p1}[REDACTED:BASIC_AUTH]`,
  },
  {
    name: "BEARER_TOKEN",
    regex: /\bBearer\s+([A-Za-z0-9._~+/-]{20,})\b/gi,
    replace: (_match, _token) => "Bearer [REDACTED:BEARER_TOKEN]",
  },

  // 6. JSON Web Tokens (JWT)
  {
    name: "JWT_TOKEN",
    regex: /\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
    replace: () => "[REDACTED:JWT_TOKEN]",
  },

  // 7. Passwords in Connection Strings (postgres://user:pass@host)
  {
    name: "URI_PASSWORD",
    // The lookbehind keeps a long run of letters from being rescanned from every position (it was quadratic).
    // userinfo is scheme://user:password@ . A port followed by a later "@" (for example
    // https://registry.npmjs.org:443/@types/node) has a "/" before the "@", so it is not userinfo.
    // The lookbehind lets a match start only at the beginning of a scheme-like run: without it
    // a long run of letters is rescanned from every position (quadratic time).
    regex: /((?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^:/\s@]*:)([^\s/]+)(@)/gi,
    replace: (_match, p1, _pass, p3) => `${p1}[REDACTED:PASSWORD]${p3}`,
  },
];

export class SecretRedactor {
  private exactSecrets = new Map<string, string>(); // secret -> label
  private patterns: SecretPattern[] = [...DEFAULT_PATTERNS];

  constructor(initialSecrets?: Record<string, string>) {
    if (initialSecrets) {
      for (const [name, val] of Object.entries(initialSecrets)) {
        this.registerSecret(name, val);
      }
    }
  }

  /**
   * Registers a secret name and value, automatically registering raw, base64, and url-encoded variants.
   */
  registerSecret(name: string, value: string): void {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length < 6) return;

    const label = `[REDACTED:${name.toUpperCase()}]`;

    // 1. Raw exact secret
    this.exactSecrets.set(trimmed, label);

    // 2. Base64 encoded variant
    try {
      const b64 = Buffer.from(trimmed, "utf8").toString("base64");
      if (b64.length >= 8) {
        this.exactSecrets.set(b64, `[REDACTED:${name.toUpperCase()}_BASE64]`);
      }
    } catch {
      // ignore
    }

    // 3. URL encoded variant
    try {
      const urlEnc = encodeURIComponent(trimmed);
      if (urlEnc !== trimmed) {
        this.exactSecrets.set(urlEnc, `[REDACTED:${name.toUpperCase()}_URLENC]`);
      }
    } catch {
      // ignore
    }
  }

  /**
   * Scans an environment object and registers all keys matching secret patterns.
   */
  registerFromEnvironment(env: Record<string, string | undefined> = process.env): void {
    for (const [key, val] of Object.entries(env)) {
      if (!val || val.length < 6) continue;
      if (SECRET_ENV_REGEX.test(key)) {
        this.registerSecret(key, val);
      }
    }
  }

  /**
   * Redacts all registered exact secrets and pattern matches from text.
   */
  redact(input: string): string {
    if (!input) return "";

    let result = input;

    // Layer 1: Exact value redaction
    for (const [secret, label] of this.exactSecrets.entries()) {
      if (result.includes(secret)) {
        result = result.split(secret).join(label);
      }
    }

    // Layer 2: Pattern-based heuristic redaction
    for (const pat of this.patterns) {
      result = result.replace(pat.regex, pat.replace);
    }

    return result;
  }

  /**
   * Checks whether the input string contains any registered exact secret.
   */
  hasSecret(input: string): boolean {
    if (!input) return false;
    for (const secret of this.exactSecrets.keys()) {
      if (input.includes(secret)) return true;
    }
    return false;
  }

  clear(): void {
    this.exactSecrets.clear();
  }
}

export const defaultRedactor = new SecretRedactor();
defaultRedactor.registerFromEnvironment();

export function redactSecrets(input: string): string {
  return defaultRedactor.redact(input);
}

/**
 * Redacts a stream chunk by chunk without leaking a secret split across chunks: output is
 * released up to the last whitespace, so a partial token (or an unfinished private-key
 * block) is held until the rest arrives. Call flush() at the end of the stream.
 */
export class StreamRedactor {
  private carry = "";

  constructor(
    private readonly redact: (text: string) => string = redactSecrets,
    private readonly maxHold = 4096,
  ) {}

  push(text: string): string {
    const all = this.carry + text;
    let cut = 0;
    for (let i = all.length - 1; i >= 0; i--) {
      if (/\s/.test(all[i] ?? "")) {
        cut = i + 1;
        break;
      }
    }
    // A private-key block without its END line is held whole.
    const begin = all.lastIndexOf("-----BEGIN ");
    if (begin >= 0 && begin < cut && all.indexOf("-----END ", begin) < 0) cut = begin;
    // Never hold more than maxHold chars (a long run with no whitespace is emitted).
    if (all.length - cut > this.maxHold) cut = all.length - this.maxHold;
    this.carry = all.slice(cut);
    return cut > 0 ? this.redact(all.slice(0, cut)) : "";
  }

  flush(): string {
    const rest = this.carry;
    this.carry = "";
    return rest ? this.redact(rest) : "";
  }
}
