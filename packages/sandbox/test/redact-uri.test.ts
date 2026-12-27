import { describe, expect, it } from "vitest";
import { redactSecrets } from "../src/redact.js";

describe("URI_PASSWORD redaction (P08-T06)", () => {
  it.each([
    "https://registry.npmjs.org:443/@types/node",
    "https://registry.npmjs.org:443/@scope/pkg/-/pkg-1.0.0.tgz",
    "http://localhost:3000/@user/profile",
    "https://github.com/org/repo@v1",
    "git@github.com:org/repo.git",
    "see https://example.com:8080/a and mail me@example.com",
  ])("leaves %s untouched", (url) => {
    expect(redactSecrets(url)).toBe(url);
  });

  it.each([
    [
      "postgres://app:hunter2@db.internal:5432/prod",
      "postgres://app:[REDACTED:PASSWORD]@db.internal:5432/prod",
    ],
    ["https://user:pa55@host.example/x@y", "https://user:[REDACTED:PASSWORD]@host.example/x@y"],
    ["HTTP://u:secret@h/", "HTTP://u:[REDACTED:PASSWORD]@h/"],
    // A raw "@" inside the password must not leak its tail.
    ["postgres://u:s3cr3tP@ssw0rd!@db:5432/p", "postgres://u:[REDACTED:PASSWORD]@db:5432/p"],
    ["redis://:onlypass@cache:6379", "redis://:[REDACTED:PASSWORD]@cache:6379"],
  ])("redacts userinfo passwords: %s", (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });
});

describe("redaction speed", () => {
  it("handles a long run of letters in linear time", () => {
    const text = JSON.stringify({ t: "a".repeat(300_000) });
    const started = Date.now();
    expect(redactSecrets(text)).toBe(text);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
