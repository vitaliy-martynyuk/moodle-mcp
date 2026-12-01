import type { Logger } from "../log.js";
import { registerSecret } from "../log.js";
import { MoodleClient } from "../moodle/client.js";
import { MoodleError, mapMoodleError } from "../moodle/errors.js";
import type { SiteInfo } from "../moodle/types.js";
import { toFormBody } from "../moodle/params.js";
import { readMoodleCredentials } from "../secrets.js";
import type { TokenStore } from "./tokenStore.js";

export type TokenSource = "env" | "store" | "none";

export const MOBILE_SERVICE = "moodle_mobile_app";
const SITE_INFO_TTL_MS = 30 * 60 * 1000;

export interface AuthStatus {
  signedIn: boolean;
  url: string;
  tokenSource: TokenSource;
  username?: string;
  fullname?: string;
  userid?: number;
  /** Why signedIn is false (no token, expired token, network…). */
  reason?: string;
}

/**
 * Owns the current token and cached site info. One per server process.
 * Passwords never travel through tool arguments or output. Sign-in uses either the CLI prompt
 * or credentials read server-side from the secrets file (MOODLE_SECRETS_FILE).
 */
export class Session {
  private token: string | null = null;
  private source: TokenSource = "none";
  private siteInfo: { value: SiteInfo; at: number } | null = null;
  /** Set by logout(): suppresses automatic re-login until an explicit login. */
  private signedOutByUser = false;
  readonly client: MoodleClient;

  constructor(
    private readonly opts: {
      url: string;
      envToken: string | undefined;
      store: TokenStore;
      lang?: string | undefined;
      timeoutMs?: number;
      log?: Logger | undefined;
      fetch?: typeof fetch;
      /** secrets.yaml with moodle.username/password; enables loginFromSecrets / auto re-login. */
      secretsFile?: string | undefined;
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

  get tokenSource(): TokenSource {
    return this.source;
  }

  /** Loads the token from env (preferred) or the token store. */
  async init(): Promise<void> {
    if (this.opts.envToken) {
      this.setToken(this.opts.envToken, "env");
      return;
    }
    const stored = await this.opts.store.get(this.url);
    if (stored) this.setToken(stored.token, "store");
  }

  /**
   * Re-reads the token store so a `kntu-moodle-mcp login` / logout done in a terminal
   * applies to the running server without restarting it. Env tokens are fixed.
   */
  async refresh(): Promise<void> {
    if (this.source === "env") return;
    const stored = await this.opts.store.get(this.url);
    if (!stored) {
      if (this.token) {
        this.token = null;
        this.source = "none";
        this.siteInfo = null;
      }
    } else if (stored.token !== this.token) {
      this.setToken(stored.token, "store");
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
    const base = { url: this.url, tokenSource: this.source };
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
   * Exchanges username/password for a mobile-service token, verifies it, and stores it.
   * The password is used for this single request only and is never stored or logged.
   */
  async login(username: string, password: string): Promise<SiteInfo> {
    registerSecret(password);
    const data = await this.client.request(
      `${this.url}/login/token.php`,
      toFormBody({ username, password, service: MOBILE_SERVICE }),
    );
    if (!data || typeof data !== "object") throw new MoodleError("MOODLE_ERROR", "Unexpected response from login.");
    const res = data as { token?: string; privatetoken?: string; error?: string; errorcode?: string };
    if (!res.token) {
      throw res.error || res.errorcode ? mapMoodleError(res) : new MoodleError("MOODLE_ERROR", "Login failed.");
    }

    this.signedOutByUser = false;
    const previous = { token: this.token, source: this.source };
    this.setToken(res.token, "store");
    registerSecret(res.privatetoken);
    try {
      const info = await this.getSiteInfo(true);
      await this.opts.store.set({
        url: this.url,
        token: res.token,
        ...(res.privatetoken ? { privatetoken: res.privatetoken } : {}),
        username: info.username,
        createdAt: new Date().toISOString(),
      });
      return info;
    } catch (err) {
      this.token = previous.token;
      this.source = previous.source;
      this.siteInfo = null;
      throw err;
    }
  }

  /** True when credentials can be read from a secrets file, so sign-in needs no user action. */
  get canLoginFromSecrets(): boolean {
    return Boolean(this.opts.secretsFile) && this.source !== "env";
  }

  /** Automatic (unprompted) re-login is allowed unless the user explicitly signed out. */
  get canAutoLogin(): boolean {
    return this.canLoginFromSecrets && !this.signedOutByUser;
  }

  get secretsFile(): string | undefined {
    return this.opts.secretsFile;
  }

  /** Signs in with moodle.username/password from the secrets file. Throws CREDENTIALS_MISSING if unusable. */
  async loginFromSecrets(): Promise<SiteInfo> {
    if (!this.opts.secretsFile) {
      throw new MoodleError("CREDENTIALS_MISSING", "No secrets file configured (MOODLE_SECRETS_FILE).");
    }
    const { username, password } = await readMoodleCredentials(this.opts.secretsFile);
    this.opts.log?.info(`signing in as ${username} using credentials from the secrets file`);
    return this.login(username, password);
  }

  /** Forgets the stored token. A token supplied through MOODLE_TOKEN can't be removed from here. */
  async logout(): Promise<{ removed: boolean; note?: string }> {
    const removed = await this.opts.store.delete(this.url);
    this.signedOutByUser = true;
    if (this.source === "env") {
      return { removed, note: "MOODLE_TOKEN is set in the environment; remove it from the MCP server config to sign out fully." };
    }
    this.token = null;
    this.source = "none";
    this.siteInfo = null;
    return { removed };
  }

  private setToken(token: string, source: TokenSource): void {
    registerSecret(token);
    this.token = token;
    this.source = source;
    this.siteInfo = null;
  }
}
