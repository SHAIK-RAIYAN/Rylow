import { redactSecrets } from "@rylow/core";
import { rylowUserAgent } from "@rylow/protocol";
import type { WebFetchCache } from "./cache.js";
import { htmlToMarkdown } from "./html-to-md.js";
import { createPinnedFetch } from "./pinned-fetch.js";
import { checkUrlSafety } from "./ssrf.js";
import type { WebFetchInput, WebFetchOptions, WebFetchOutput } from "./types.js";

const MAX_REDIRECTS = 5;

/**
 * Fetches an HTTP/HTTPS resource with SSRF checks, redirect safety verification,
 * content size cap, format conversion, and secret redaction.
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §4
 */
export async function fetchUrl(
  input: WebFetchInput,
  options: WebFetchOptions = {},
  signal?: AbortSignal,
  cache?: WebFetchCache,
): Promise<WebFetchOutput> {
  // 1. Prevent credential exfiltration in the request URL
  const redactedUrl = redactSecrets(input.url);
  if (redactedUrl !== input.url) {
    throw new Error("POLICY_SECRET_IN_URL: Secret or credential detected in URL");
  }

  // 2. Check in-memory session cache
  if (cache) {
    const cached = cache.get(input.url);
    if (cached) {
      return cached;
    }
  }

  // 3. Initial URL parse & safety validation
  let currentUrl = new URL(input.url);
  const initialSafety = await checkUrlSafety(currentUrl, options);
  if (!initialSafety.safe) {
    throw new Error(initialSafety.reason ?? "POLICY_SSRF_BLOCKED: URL failed safety check");
  }

  // Default transport pins each connection to the address vetted at connect time, so a
  // hostname cannot resolve to a public IP for the check and a private IP for the connect.
  const fetchImpl =
    options.fetchFn ??
    createPinnedFetch({
      allowPrivateNetwork: options.allowPrivateNetwork,
      resolve: options.lookupFn,
    });
  const timeoutMs = options.timeoutMs ?? 20000;
  const maxBytes = Math.min(input.maxBytes ?? 200000, options.maxFetchBytes ?? 200000);

  let redirectCount = 0;
  let response: Response | null = null;

  while (redirectCount <= MAX_REDIRECTS) {
    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

    const onCallerAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timeoutTimer);
        throw new Error("OPERATION_ABORTED: Request aborted by caller");
      }
      signal.addEventListener("abort", onCallerAbort, { once: true });
    }

    try {
      response = await fetchImpl(currentUrl.toString(), {
        method: "GET",
        headers: {
          "User-Agent": rylowUserAgent(),
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,application/json;q=0.7,*/*;q=0.5",
        },
        redirect: "manual",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutTimer);
      if (signal) {
        signal.removeEventListener("abort", onCallerAbort);
      }
    }

    // Handle redirects (301, 302, 303, 307, 308)
    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      redirectCount++;
      if (redirectCount > MAX_REDIRECTS) {
        throw new Error(`TOO_MANY_REDIRECTS: Exceeded maximum ${MAX_REDIRECTS} redirects`);
      }

      const location = response.headers.get("location");
      if (!location) {
        throw new Error(
          `REDIRECT_FAILED: Received HTTP ${response.status} without Location header`,
        );
      }

      const nextUrl = new URL(location, currentUrl);

      // Verify no secret in redirect URL
      if (redactSecrets(nextUrl.toString()) !== nextUrl.toString()) {
        throw new Error("POLICY_SECRET_IN_URL: Secret or credential detected in redirect URL");
      }

      // Verify SSRF safety of redirect destination
      const redirectSafety = await checkUrlSafety(nextUrl, options);
      if (!redirectSafety.safe) {
        throw new Error(
          redirectSafety.reason ?? "POLICY_SSRF_BLOCKED: Redirect target failed safety check",
        );
      }

      currentUrl = nextUrl;
      continue;
    }

    // Non-redirect response obtained
    break;
  }

  if (!response) {
    throw new Error("FETCH_FAILED: No response received");
  }

  const contentType = response.headers.get("content-type") || "text/plain";
  const rawText = await response.text();

  let truncated = false;
  let rawContent = rawText;
  if (rawContent.length > maxBytes) {
    rawContent = rawContent.slice(0, maxBytes);
    truncated = true;
  }

  // Format conversion
  let processedContent = rawContent;
  const format = input.format ?? "markdown";

  if (format === "markdown") {
    if (
      contentType.toLowerCase().includes("html") ||
      rawContent.trim().toLowerCase().startsWith("<!doctype") ||
      rawContent.trim().toLowerCase().startsWith("<html")
    ) {
      processedContent = htmlToMarkdown(rawContent);
    }
  } else if (format === "text") {
    if (
      contentType.toLowerCase().includes("html") ||
      rawContent.trim().toLowerCase().startsWith("<!doctype") ||
      rawContent.trim().toLowerCase().startsWith("<html")
    ) {
      processedContent = htmlToMarkdown(rawContent);
    }
  }

  // Redact any exposed secrets in content
  const content = redactSecrets(processedContent);

  const output: WebFetchOutput = {
    url: input.url,
    finalUrl: currentUrl.toString(),
    status: response.status,
    contentType,
    content,
    truncated,
  };

  // Cache successful responses
  if (cache && response.status >= 200 && response.status < 400) {
    cache.set(input.url, output);
  }

  return output;
}
