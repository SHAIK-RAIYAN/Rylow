// Global test setup and offline network guard
const originalFetch = globalThis.fetch;

globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const urlString =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const parsed = new URL(urlString, "http://localhost");

  // Allow loopback/local test servers only
  if (
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "::1"
  ) {
    if (originalFetch) {
      return originalFetch(input, init);
    }
    throw new Error(`Local fetch not available: ${urlString}`);
  }

  // Outbound non-local requests are strictly forbidden in tests
  const error = new Error(
    `NETWORK_IN_TEST: Outbound network call to ${urlString} blocked by test runner.`,
  );
  error.name = "NETWORK_IN_TEST";
  throw error;
};
