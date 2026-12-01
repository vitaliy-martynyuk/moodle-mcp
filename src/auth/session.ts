import type { Logger } from "../log.js";
import { registerSecret } from "../log.js";
import { MoodleClient } from "../moodle/client.js";
import { MoodleError, mapMoodleError } from "../moodle/errors.js";
import { toFormBody } from "../moodle/params.js";
import type { SiteInfo } from "../moodle/types.js";
import { readMoodleCredentials } from "../secrets.js";
import type { TokenStore } from "./tokenStore.js";

const MOBILE_SERVICE = "moodle_mobile_app";
const SITE_INFO_TTL_MS = 30 * 60 * 1000;

export interface AuthStatus {
  signedIn: boolean;
  url: string;
  username?: string;
  fullname?: string;
  userid?: number;
  /** Why signedIn is false (no token, expired token, network…). */
  reason?: string;
}

/**
 * Owns the current token and cached site info. One per server process.
 *
 * The only way to sign in is with `moodle.username` / `moodle.password` from the secrets file
 * (MOODLE_SECRETS_FILE), which this class reads itself. Passwords never travel through tool
 * arguments or output. The resulting token is cached in the token store.
 */
export class Session {
  private token: string | null = null;
  private siteInfo: { value: SiteInfo; at: number } | null = null;
  /** Set by logout(): suppresses automatic re-login until an explicit login. */
  private signedOutByUser = false;
  readonly client: MoodleClient;

  constructor(
    private readonly opts: {
      url: string;
      store: TokenStore;
      /** secrets.yaml with moodle.username/password. Without it the session can't sign in. */
      secretsFile?: string | undefined;
      lang?: string | undefined;
      timeoutMs?: number;
      log?: Logger | undefined;
      fetch?: typeof fetch;
    },
  ) {
    this.client = new MoodleClient({
      url: opts.url,
      getToken: () => this.token,
      lang: opts.lang,
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      log: opts.log,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
  }

  get url(): string {
    return this.client.url;
  }

  get secretsFile(): string | undefined {
    return this.opts.secretsFile;
  }

  /** True when a secrets file is configured, so sign-in needs no user action. */
  get canLogin(): boolean {
    return Boolean(this.opts.secretsFile);
  }

  /** Automatic (unprompted) re-login is allowed unless the user explicitly signed out. */
  get canAutoLogin(): boolean {
    return this.canLogin && !this.signedOutByUser;
  }

  /** Loads the cached token, if any. */
  async init(): Promise<void> {
    await this.refresh();
  }

  /**
   * Re-reads the token store, so a login/logout by another process (e.g. the CLI)
   * applies to the running server without a restart.
   */
  async refresh(): Promise<void> {
    const stored = await this.opts.store.get(this.url);
    if (!stored) {
      if (this.token) this.clearToken();
    } else if (stored.token !== this.token) {
      this.setToken(stored.token);
    }
  }

  hasToken(): boolean {
    return this.token !== null;
  }

  /** core_webservice_get_site_info, cached for 30 min. Throws AUTH_REQUIRED when signed out. */
  async getSiteInfo(force = false): Promise<SiteInfo> {
    if (!force && this.siteInfo && Date.now() - this.siteInfo.at < SITE_INFO_TTL_MS) return this.siteInfo.value;
    const value = await this.client.call<SiteInfo>("core_webservice_get_site_info");
    this.siteInfo = { value, at: Date.now() };
    return value;
  }

  /** Names of WS functions this token may call, or null if unknown (signed out). */
  async availableFunctions(): Promise<Set<string> | null> {
    if (!this.hasToken()) return null;
    const info = await this.getSiteInfo();
    return new Set(info.functions.map((f) => f.name));
  }

  /** Never throws. Reports whether the current token works. */
  async status(): Promise<AuthStatus> {
    const base = { url: this.url };
    if (!this.hasToken()) return { ...base, signedIn: false, reason: "No token stored yet." };
    try {
      const info = await this.getSiteInfo(true);
      return { ...base, signedIn: true, username: info.username, fullname: info.fullname, userid: info.userid };
    } catch (err) {
      const reason = err instanceof MoodleError ? `${err.code}: ${err.message}` : String(err);
      return { ...base, signedIn: false, reason };
    }
  }

  /**
   * Signs in with moodle.username/password from the secrets file and caches the token.
   * Throws CREDENTIALS_MISSING (no file/fields), INVALID_LOGIN, or a network/Moodle error.
   */
  async login(): Promise<SiteInfo> {
    if (!this.opts.secretsFile) {
      throw new MoodleError(
        "CREDENTIALS_MISSING",
        "No secrets file configured. Set MOODLE_SECRETS_FILE to a secrets.yaml with moodle.username/password.",
      );
    }
    const { username, password } = await readMoodleCredentials(this.opts.secretsFile);
    this.opts.log?.info(`signing in as ${username} using credentials from the secrets file`);

    const data = await this.client.request(
      `${this.url}/login/token.php`,
      toFormBody({ username, password, service: MOBILE_SERVICE }),
    );
    if (!data || typeof data !== "object") throw new MoodleError("MOODLE_ERROR", "Unexpected response from login.");
    // token.php also returns a `privatetoken` (it can open a full web session). It's deliberately ignored.
    const res = data as { token?: string; error?: string; errorcode?: string };
    if (!res.token) {
      throw res.error || res.errorcode ? mapMoodleError(res) : new MoodleError("MOODLE_ERROR", "Login failed.");
    }

    this.signedOutByUser = false;
    const previous = this.token;
    this.setToken(res.token);
    try {
      const info = await this.getSiteInfo(true);
      await this.opts.store.set({
        url: this.url,
        token: res.token,
        username: info.username,
        createdAt: new Date().toISOString(),
      });
      return info;
    } catch (err) {
      if (previous) this.setToken(previous);
      else this.clearToken();
      throw err;
    }
  }

  /** Forgets the cached token and turns off automatic re-login until the next explicit login. */
  async logout(): Promise<{ removed: boolean }> {
    const removed = await this.opts.store.delete(this.url);
    this.signedOutByUser = true;
    this.clearToken();
    return { removed };
  }

  private setToken(token: string): void {
    registerSecret(token);
    this.token = token;
    this.siteInfo = null;
  }

  private clearToken(): void {
    this.token = null;
    this.siteInfo = null;
  }
}
