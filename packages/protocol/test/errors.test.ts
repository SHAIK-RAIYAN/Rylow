import { describe, expect, it } from "vitest";
import {
  ErrorCode,
  errorAudienceSchema,
  errorClassSchema,
  RylowError,
  rylowErrorDataSchema,
} from "../src/errors.js";

describe("Errors module", () => {
  it("validates standard error classes and audiences", () => {
    expect(errorClassSchema.parse("provider")).toBe("provider");
    expect(errorClassSchema.parse("policy")).toBe("policy");
    expect(() => errorClassSchema.parse("invalid_class")).toThrow();

    expect(errorAudienceSchema.parse("model")).toBe("model");
    expect(errorAudienceSchema.parse("user")).toBe("user");
    expect(errorAudienceSchema.parse("both")).toBe("both");
    expect(() => errorAudienceSchema.parse("nobody")).toThrow();
  });

  it("instantiates and serializes RylowError", () => {
    const err = new RylowError({
      code: ErrorCode.PROVIDER_RETRYABLE,
      class: "provider",
      retryable: true,
      userMessage: "Rate limit reached. Retrying...",
      detail: "HTTP 429 Too Many Requests",
      hint: "Check quota at console",
      cause: {
        code: "429",
        message: "Too Many Requests",
        status: 429,
        provider: "openai",
      },
      audience: "both",
      eventId: "evt_01HZX48S2N57D1H8K4NRPW9Q00",
    });

    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(RylowError);
    expect(err.name).toBe("RylowError");
    expect(err.code).toBe(ErrorCode.PROVIDER_RETRYABLE);
    expect(err.class).toBe("provider");
    expect(err.retryable).toBe(true);
    expect(err.userMessage).toBe("Rate limit reached. Retrying...");
    expect(err.detail).toBe("HTTP 429 Too Many Requests");
    expect(err.hint).toBe("Check quota at console");
    expect(err.cause?.status).toBe(429);
    expect(err.audience).toBe("both");

    const json = err.toJSON();
    expect(rylowErrorDataSchema.parse(json)).toEqual(json);
  });

  it("handles minimal RylowError without optional fields", () => {
    const err = new RylowError({
      code: ErrorCode.POLICY_DENIED,
      class: "policy",
      retryable: false,
      userMessage: "Command execution denied by policy",
      audience: "model",
    });

    expect(err.detail).toBeUndefined();
    expect(err.hint).toBeUndefined();
    expect(err.cause).toBeUndefined();
    expect(err.eventId).toBeUndefined();

    const json = err.toJSON();
    expect(json.detail).toBeUndefined();
    expect(rylowErrorDataSchema.parse(json)).toEqual(json);
  });

  it("rejects invalid error schema payload", () => {
    expect(() =>
      rylowErrorDataSchema.parse({
        code: "",
        class: "invalid",
        retryable: "yes",
        userMessage: "",
      }),
    ).toThrow();
  });
});
