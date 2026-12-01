/**
 * Shared HTTP policy for API clients (0.2.0, hardened in 0.3.0).
 *
 * The rule (same spirit as the OSV client in v1): a network failure,
 * a 429 or a 5xx means the check cannot verify anything, so the run
 * fails loudly (exit 2) — never a silent pass. A 4xx is returned to
 * the caller, which decides what it means (usually "the token cannot
 * see that resource" → skipped with the status named).
 *
 * Hardening added in 0.3.0, because these clients send credentials to
 * infrastructure the tool does not control:
 * - Redirects are NOT followed. A 3xx is a failure: a redirect with
 *   an Authorization header is how a token leaks to another host.
 * - Every request carries a User-Agent (GitHub requires one).
 * - Response bodies are capped while streaming, so a hostile or
 *   broken endpoint cannot OOM the runner.
 * - Transient failures (network, 429, 5xx) are retried with backoff
 *   in production; an injected fetch (tests) is not retried.
 */

export const REQUEST_TIMEOUT_MS = 10_000;

/** Buffered bodies above this are refused (8 MB). */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export const USER_AGENT = "pipeline-doctor";

const RETRY_DELAYS_MS = [500, 1500];

export interface ApiResponse {
  status: number;
  text: string;
}

export interface ApiHeadersInit {
  [header: string]: string;
}

export interface ApiRequestInit {
  method?: string;
  headers?: ApiHeadersInit;
}

export interface ApiGetOptions {
  /** 0 disables retries. Defaults to 2 for the real fetch, 0 for a stub. */
  retries?: number;
  /** Injectable sleep for backoff — tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  /** Called before each retry. Defaults to a one-line stderr note. */
  onRetry?: (notice: {
    attempt: number;
    attempts: number;
    reason: string;
    delayMs: number;
    url: string;
  }) => void;
  /** Overrides the User-Agent suffix (tests keep it deterministic). */
  userAgent?: string;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function defaultOnRetry(notice: {
  attempt: number;
  attempts: number;
  reason: string;
  delayMs: number;
  url: string;
}): void {
  console.error(
    `pipeline-doctor: request failed (${notice.reason}) — retrying in ${notice.delayMs}ms (attempt ${notice.attempt + 1}/${notice.attempts})`,
  );
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status < 600);
}

/**
 * Reads a response body while enforcing a byte cap, so a hostile
 * endpoint cannot make the runner buffer gigabytes. Works on the
 * streaming body a real `fetch` returns.
 */
async function readBodyCapped(
  response: Response,
  maxBytes: number = MAX_RESPONSE_BYTES,
): Promise<string> {
  if (response.body === null || response.body === undefined) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(
        `response body exceeds ${Math.round(maxBytes / (1024 * 1024))} MB — refusing to buffer it`,
      );
    }
    chunks.push(Buffer.from(value));
  }
  // Concatenate first: a multi-byte UTF-8 character may be split
  // across chunks, and decoding each chunk alone would corrupt it.
  return Buffer.concat(chunks).toString("utf8");
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the requested endpoint";
  }
}

export async function apiGet(
  url: string,
  init: ApiRequestInit,
  fetchFn: typeof fetch,
  options: ApiGetOptions = {},
): Promise<ApiResponse> {
  const host = hostOf(url);
  const retries =
    options.retries ?? (fetchFn === globalThis.fetch ? 2 : 0);
  const total = retries + 1;
  const sleep = options.sleep ?? defaultSleep;
  const notify = options.onRetry ?? defaultOnRetry;
  const userAgent = options.userAgent ?? USER_AGENT;

  let lastError: unknown = null;
  for (let attempt = 1; attempt <= total; attempt++) {
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: init.method,
        headers: { "user-agent": userAgent, ...(init.headers ?? {}) },
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      lastError = error;
      if (attempt < total) {
        const delayMs = RETRY_DELAYS_MS[attempt - 1] ?? 1500;
        notify({
          attempt,
          attempts: total,
          reason: error instanceof Error ? error.message : String(error),
          delayMs,
          url,
        });
        await sleep(delayMs);
        continue;
      }
      throw new Error(
        `request to ${host} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (response.status >= 300 && response.status < 400) {
      // A redirect under a credential-bearing request is not
      // something to follow silently.
      throw new Error(
        `${host} returned HTTP ${response.status} (redirect) — refusing to follow a redirect with credentials`,
      );
    }

    if (isRetryableStatus(response.status)) {
      lastError = new Error(`HTTP ${response.status}`);
      if (attempt < total) {
        const delayMs = RETRY_DELAYS_MS[attempt - 1] ?? 1500;
        notify({
          attempt,
          attempts: total,
          reason: `HTTP ${response.status}`,
          delayMs,
          url,
        });
        await sleep(delayMs);
        continue;
      }
      throw new Error(
        `${host} returned HTTP ${response.status} — retry later, the check cannot verify anything right now`,
      );
    }

    let text: string;
    try {
      text = await readBodyCapped(response);
    } catch (error) {
      throw new Error(
        `${host} response could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return { status: response.status, text };
  }

  // Unreachable — the loop always returns or throws.
  throw lastError instanceof Error
    ? lastError
    : new Error(`request to ${host} failed`);
}
