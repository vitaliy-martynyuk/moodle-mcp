import type { Logger } from "../log.js";
import { isMoodleErrorPayload, MoodleError, mapMoodleError } from "./errors.js";
import { type ParamValue, toFormBody } from "./params.js";

export type FetchLike = typeof fetch;

export interface MoodleClientOptions {
  /** Site root without trailing slash. */
  url: string;
  /** Returns the current token, or null when signed out. Called per request so login/logout apply live. */
  getToken: () => string | null;
  lang?: string | undefined;
  timeoutMs?: number;
  /** Max concurrent requests. */
  concurrency?: number;
  /** Minimum gap between request starts, in ms (~5 req/s by default). */
  minIntervalMs?: number;
  /** Retries for network errors / 5xx / maintenance. */
  retries?: number;
  log?: Logger | undefined;
  fetch?: FetchLike;
  /** Overridable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * The only layer that knows Moodle URLs, wstoken and the Moodle error envelope.
 * Everything above it calls `call(wsfunction, params)`.
 */
export class MoodleClient {
  readonly url: string;
  private readonly opts: Required<Omit<MoodleClientOptions, "lang" | "log">> &
    Pick<MoodleClientOptions, "lang" | "log">;
  private active = 0;
  private readonly queue: (() => void)[] = [];
  private lastStart = 0;

  constructor(options: MoodleClientOptions) {
    this.url = options.url.replace(/\/+$/, "");
    this.opts = {
      timeoutMs: 20_000,
      concurrency: 4,
      minIntervalMs: 200,
      retries: 3,
      fetch: globalThis.fetch.bind(globalThis),
      sleep: defaultSleep,
      ...options,
    };
  }

  /** Calls a Web Service function via REST and returns the parsed JSON response. */
  async call<T = unknown>(wsfunction: string, params: Record<string, ParamValue> = {}): Promise<T> {
    const token = this.opts.getToken();
    if (!token) {
      throw new MoodleError("AUTH_REQUIRED", "Not signed in to Moodle. Use the moodle:login skill to sign in.");
    }
    const endpoint = `${this.url}/webservice/rest/server.php?moodlewsrestformat=json&wsfunction=${encodeURIComponent(wsfunction)}`;
    const body = toFormBody({
      ...params,
      wstoken: token,
      ...(this.opts.lang ? { moodlewslang: this.opts.lang } : {}),
    });
    this.opts.log?.debug(`call ${wsfunction}`);
    const data = await this.request(endpoint, body);
    if (isMoodleErrorPayload(data)) throw mapMoodleError(data);
    return data as T;
  }

  /**
   * POSTs form data and returns parsed JSON (or null for an empty body).
   * Applies throttling, timeout and retry. Public so auth can reuse it for /login/token.php.
   */
  async request(url: string, body: URLSearchParams): Promise<unknown> {
    let attempt = 0;
    for (;;) {
      try {
        const res = await this.throttled(() =>
          this.opts.fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
            body,
            signal: AbortSignal.timeout(this.opts.timeoutMs),
          }),
        );
        if (res.status >= 500) {
          throw new MoodleError("NETWORK_ERROR", `Moodle responded with HTTP ${res.status}.`, undefined, true);
        }
        const text = await res.text();
        if (!res.ok) {
          throw new MoodleError("MOODLE_ERROR", `Moodle responded with HTTP ${res.status}.`);
        }
        if (text.trim() === "") return null;
        try {
          return JSON.parse(text) as unknown;
        } catch {
          // Moodle sometimes serves an HTML page (maintenance, proxy errors) instead of JSON.
          const maintenance = /maintenance|обслуговуванн/i.test(text);
          throw new MoodleError(
            maintenance ? "MAINTENANCE" : "MOODLE_ERROR",
            maintenance ? "The Moodle site is in maintenance mode." : "Moodle returned a non-JSON response.",
            undefined,
            maintenance,
          );
        }
      } catch (err) {
        const e = normaliseError(err);
        if (!e.retryable || attempt >= this.opts.retries) throw e;
        const delay = 500 * 2 ** attempt + Math.floor(Math.random() * 250);
        attempt++;
        this.opts.log?.warn(`retry ${attempt}/${this.opts.retries} in ${delay}ms: ${e.message}`);
        await this.opts.sleep(delay);
      }
    }
  }

  private async throttled<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.opts.concurrency) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      const wait = this.lastStart + this.opts.minIntervalMs - Date.now();
      this.lastStart = Date.now() + Math.max(0, wait);
      if (wait > 0) await this.opts.sleep(wait);
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

function normaliseError(err: unknown): MoodleError {
  if (err instanceof MoodleError) return err;
  const name = (err as { name?: string })?.name;
  if (name === "TimeoutError" || name === "AbortError") {
    return new MoodleError("NETWORK_ERROR", "Request to Moodle timed out.", undefined, true);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return new MoodleError("NETWORK_ERROR", `Could not reach Moodle: ${msg}`, undefined, true);
}
