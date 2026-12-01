import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Session } from "../../src/auth/session.js";
import { TokenStore } from "../../src/auth/tokenStore.js";
import { fakeFetch, SITE_INFO, silentLog, tempHome } from "../helpers.js";

const URL_ = "https://mdl.example.test";

async function setup(routes: Parameters<typeof fakeFetch>[0], opts: { creds?: string; noSecrets?: boolean } = {}) {
  const home = await tempHome();
  const store = new TokenStore(home);
  let secretsFile: string | undefined;
  if (!opts.noSecrets) {
    secretsFile = path.join(home, "secrets.yaml");
    await writeFile(secretsFile, `moodle:\n  ${opts.creds ?? `username: "student1"\n  password: "pa55word!"`}\n`);
  }
  const { fetch, calls } = fakeFetch(routes);
  const session = new Session({ url: URL_, store, secretsFile, log: silentLog, fetch });
  await session.init();
  return { session, store, calls, home };
}

describe("Session", () => {
  it("logs in from the secrets file via token.php (mobile service) and stores only the token", async () => {
    const { session, store, calls } = await setup({
      "/login/token.php": () => ({ token: "newtoken123", privatetoken: "priv456789abc" }),
      core_webservice_get_site_info: () => SITE_INFO,
    });
    const info = await session.login();
    expect(info.fullname).toBe("Test Student");

    expect(calls[0]!.body.get("service")).toBe("moodle_mobile_app");
    expect(calls[0]!.body.get("username")).toBe("student1");
    expect(calls[1]!.body.get("wstoken")).toBe("newtoken123");

    const raw = await readFile(store.location, "utf8");
    expect(raw).toContain("newtoken123");
    expect(raw).not.toContain("pa55word!");
    expect(raw).not.toContain("priv456789abc"); // privatetoken is never stored
  });

  it("drops fields older versions stored (privatetoken) on the next write", async () => {
    const { store } = await setup({});
    await writeFile(
      store.location,
      JSON.stringify({
        [URL_]: { url: URL_, token: "t1", privatetoken: "legacy-private", username: "u", createdAt: "" },
      }),
    );
    expect(await store.get(URL_)).not.toHaveProperty("privatetoken");
    await store.set({ url: "https://other.test", token: "t2", username: "v", createdAt: "" });
    expect(await readFile(store.location, "utf8")).not.toContain("legacy-private");
  });

  it("reports INVALID_LOGIN and stays signed out", async () => {
    const { session } = await setup({
      "/login/token.php": () => ({ error: "Ви не пройшли ідентифікацію", errorcode: "invalidlogin" }),
    });
    await expect(session.login()).rejects.toMatchObject({ code: "INVALID_LOGIN" });
    expect(session.hasToken()).toBe(false);
  });

  it("CREDENTIALS_MISSING when no secrets file is configured", async () => {
    const { session, calls } = await setup({}, { noSecrets: true });
    expect(session.canLogin).toBe(false);
    await expect(session.login()).rejects.toMatchObject({ code: "CREDENTIALS_MISSING" });
    expect(calls).toHaveLength(0);
  });

  it("status() never throws and explains why it is signed out", async () => {
    const { session, store } = await setup({
      core_webservice_get_site_info: () => ({ exception: "e", errorcode: "invalidtoken", message: "Invalid token" }),
    });
    await store.set({ url: URL_, token: "expiredtoken1", username: "s", createdAt: "" });
    await session.refresh();
    const s = await session.status();
    expect(s.signedIn).toBe(false);
    expect(s.reason).toMatch(/AUTH_REQUIRED/);
  });

  it("refresh() picks up a login/logout done by another process", async () => {
    const { session, store } = await setup({ core_webservice_get_site_info: () => SITE_INFO });
    expect(session.hasToken()).toBe(false);
    await store.set({ url: URL_, token: "fromcli123", username: "s", createdAt: "" });
    await session.refresh();
    expect(session.hasToken()).toBe(true);
    await store.delete(URL_);
    await session.refresh();
    expect(session.hasToken()).toBe(false);
  });

  it("logout removes the token and disables auto-login until the next login", async () => {
    const { session } = await setup({
      "/login/token.php": () => ({ token: "tok-abc-123" }),
      core_webservice_get_site_info: () => SITE_INFO,
    });
    await session.login();
    expect(session.canAutoLogin).toBe(true);
    await expect(session.logout()).resolves.toEqual({ removed: true });
    expect(session.hasToken()).toBe(false);
    expect(session.canAutoLogin).toBe(false);
    await session.login();
    expect(session.canAutoLogin).toBe(true);
  });
});
