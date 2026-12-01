import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { Session } from "../../src/auth/session.js";
import { TokenStore } from "../../src/auth/tokenStore.js";
import { SITE_INFO, fakeFetch, silentLog, tempHome } from "../helpers.js";

const URL_ = "https://mdl.example.test";

async function setup(routes: Parameters<typeof fakeFetch>[0], envToken?: string) {
  const home = await tempHome();
  const store = new TokenStore(home);
  const { fetch, calls } = fakeFetch(routes);
  const session = new Session({ url: URL_, envToken, store, log: silentLog, fetch });
  await session.init();
  return { session, store, calls };
}

describe("Session", () => {
  it("logs in via token.php with the mobile service and stores only the token", async () => {
    const { session, store, calls } = await setup({
      "/login/token.php": () => ({ token: "newtoken123", privatetoken: "priv456789" }),
      core_webservice_get_site_info: () => SITE_INFO,
    });
    const info = await session.login("student1", "pa55word!");
    expect(info.fullname).toBe("Test Student");

    const tokenCall = calls[0]!;
    expect(tokenCall.body.get("service")).toBe("moodle_mobile_app");
    expect(calls[1]!.body.get("wstoken")).toBe("newtoken123");

    const raw = await readFile(store.location, "utf8");
    expect(raw).toContain("newtoken123");
    expect(raw).not.toContain("pa55word!");
    expect(session.tokenSource).toBe("store");
  });

  it("reports INVALID_LOGIN and keeps the previous state", async () => {
    const { session } = await setup({
      "/login/token.php": () => ({ error: "Ви не пройшли ідентифікацію", errorcode: "invalidlogin" }),
    });
    await expect(session.login("x", "y")).rejects.toMatchObject({ code: "INVALID_LOGIN" });
    expect(session.hasToken()).toBe(false);
  });

  it("status() never throws and explains why it is signed out", async () => {
    const { session } = await setup({
      core_webservice_get_site_info: () => ({ exception: "e", errorcode: "invalidtoken", message: "Invalid token" }),
    }, "expiredtoken1");
    const s = await session.status();
    expect(s.signedIn).toBe(false);
    expect(s.tokenSource).toBe("env");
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

  it("logout cannot remove an env token and says so", async () => {
    const { session } = await setup({}, "envtoken123");
    const r = await session.logout();
    expect(r.note).toMatch(/MOODLE_TOKEN/);
    expect(session.hasToken()).toBe(true);
  });
});
