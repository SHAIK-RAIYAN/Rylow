import { redactSecrets } from "@rylow/core";
import { rylowUserAgent } from "@rylow/protocol";
import type { WebFetchCache } from "./cache.js";
import { htmlToMarkdown } from "./html-to-md.js";
import { createPinnedFetch } from "./pinned-fetch.js";
import { checkUrlSafety } from "./ssrf.js";
import type { WebFetchInput, WebFetchOptions, WebFetchOutput } from "./types.js";

const MAX_REDIRECTS = 5;
const DEFAULT_MAX_BYTES = 200000;

/** Content types that are text. Anything else is reported, not decoded. */
function isTextType(contentType: string): boolean {
  const type = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return (
    type === "" ||
    type.startsWith("text/") ||
    type.endsWith("+json") ||
    type.endsWith("+xml") ||
    [
      "application/json",
      "application/xml",
      "application/xhtml+xml",
      "application/javascript",
      "application/x-javascript",
      "application/ecmascript",
      "application/x-www-form-urlencoded",
      "application/yaml",
      "application/x-yaml",
      "application/toml",
      "application/x-sh",
    ].includes(type)
  );
}

function charsetOf(contentType: string): string {
  const m = /charset=["']?([\w.:-]+)/i.exec(contentType);
  const label = m?.[1]?.toLowerCase();
  if (!label) return "utf-8";
  try {
    new TextDecoder(label);
    return label;
  } catch {
    return "utf-8";
  }
}

/**
 * Reads at most maxBytes of the body and cancels the stream after that, so a huge or
 * endless response never fills memory. The caller's signal stops it too.
 */
async function readCapped(
  response: Response,
  maxBytes: number,
  contentType: string,
  signal: AbortSignal,
): Promise<{ text: string; truncated: boolean }> {
  const body = response.body;
  if (!body) return { text: "", truncated: false };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  // A transport that ignores the signal must not leave the read hanging.
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  const read = () => Promise.race([reader.read(), aborted]);
  try {
    for (;;) {
      const { done, value } = await read();
      if (done) break;
      const room = maxBytes - total;
      if (value.byteLength > room) {
        if (room > 0) chunks.push(value.subarray(0, room));
        total += Math.max(room, 0);
        truncated = true;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
      if (total === maxBytes) {
        // Exactly full: truncated only if there is more.
        const next = await read();
        if (!next.done && next.value.byteLength > 0) truncated = true;
        break;
      }
    }
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    reader.cancel().catch(() => {});
  }
  const text = new TextDecoder(charsetOf(contentType), { fatal: false }).decode(
    Buffer.concat(chunks),
  );
  return { text, truncated };
}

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

  // The limit counts bytes. The tool input can lower it, never raise it above the setting.
  const configuredMax = options.maxFetchBytes ?? DEFAULT_MAX_BYTES;
  const maxBytes = Math.min(input.maxBytes ?? configuredMax, configuredMax);
  const format = input.format ?? "markdown";
  const cacheKey = `${input.url}|${format}|${maxBytes}`;

  // 2. Check in-memory session cache
  if (cache) {
    const cached = cache.get(cacheKey);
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

  if (signal?.aborted) throw new Error("OPERATION_ABORTED: Request aborted by caller");

  // One timer and one abort listener cover the whole fetch, headers and body.
  const controller = new AbortController();
  const timeoutTimer = setTimeout(
    () => controller.abort(new Error(`FETCH_TIMEOUT: No complete response within ${timeoutMs}ms`)),
    timeoutMs,
  );
  const onCallerAbort = () =>
    controller.abort(new Error("OPERATION_ABORTED: Request aborted by caller"));
  signal?.addEventListener("abort", onCallerAbort, { once: true });

  try {
    try {
      let redirectCount = 0;
      let response: Response | null = null;

      while (redirectCount <= MAX_REDIRECTS) {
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

        // Handle redirects (301, 302, 303, 307, 308)
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          // Free the socket before following or failing.
          await response.body?.cancel().catch(() => {});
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

          if (currentUrl.protocol === "https:" && nextUrl.protocol === "http:") {
            throw new Error(
              "REDIRECT_DOWNGRADE: Refused a redirect from https to http. Use the https address.",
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

      let truncated = false;
      let processedContent: string;

      if (!isTextType(contentType)) {
        await response.body?.cancel().catch(() => {});
        const size = response.headers.get("content-length");
        processedContent = `[Binary content (${contentType}${size ? `, ${size} bytes` : ""}) is not shown. Use another tool to download it.]`;
      } else {
        const read = await readCapped(response, maxBytes, contentType, controller.signal);
        truncated = read.truncated;
        const raw = read.text;
        const looksHtml =
          contentType.toLowerCase().includes("html") ||
          /^\s*<(!doctype|html)/i.test(raw.slice(0, 200));

        processedContent = raw;
        if (looksHtml && format === "markdown") {
          processedContent = htmlToMarkdown(raw, { baseUrl: currentUrl.toString() });
        } else if (looksHtml && format === "text") {
          processedContent = htmlToMarkdown(raw, { baseUrl: currentUrl.toString(), plain: true });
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
        cache.set(cacheKey, output);
      }

      return output;
    } catch (err) {
      // Say why it stopped: timeout or caller abort, not a bare AbortError.
      if (controller.signal.aborted && controller.signal.reason instanceof Error) {
        throw controller.signal.reason;
      }
      throw err;
    }
  } finally {
    clearTimeout(timeoutTimer);
    signal?.removeEventListener("abort", onCallerAbort);
  }
}
