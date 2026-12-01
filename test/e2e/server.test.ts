import { writeFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { Session } from "../../src/auth/session.js";
import { TokenStore } from "../../src/auth/tokenStore.js";
import { loadConfig } from "../../src/config.js";
import { createServer } from "../../src/server.js";
import { fakeFetch, SITE_INFO, silentLog, tempHome } from "../helpers.js";

/** `token` pre-seeds the token store (an earlier sign-in). */
async function connect(env: Record<string, string>, routes: Parameters<typeof fakeFetch>[0], token?: string) {
  const home = await tempHome();
  const config = loadConfig({ MOODLE_URL: "https://mdl.example.test", MOODLE_HOME: home, ...env });
  const { fetch } = fakeFetch(routes);
  const store = new TokenStore(home);
  if (token) await store.set({ url: config.url, token, username: "student1", createdAt: "" });
  const session = new Session({ url: config.url, store, log: silentLog, fetch, secretsFile: config.secretsFile });
  await session.init();
  const server = await createServer({ config, session, log: silentLog });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;

describe("MCP server (in-memory)", () => {
  it("signed out: lists auth tools, auth_status explains how to sign in, whoami says AUTH_REQUIRED", async () => {
    const client = await connect({}, {});
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["auth_status", "login", "logout", "whoami"]);

    const status = await client.callTool({ name: "auth_status", arguments: {} });
    expect(status.isError).toBeFalsy();
    expect(status.structuredContent).toMatchObject({ signedIn: false });
    expect(text(status)).toContain("MOODLE_SECRETS_FILE");

    const who = await client.callTool({ name: "whoami", arguments: {} });
    expect(who.isError).toBe(true);
    expect(text(who)).toMatch(/^AUTH_REQUIRED/);
    expect(text(who)).toContain("moodle:login");
  });

  it("signed in: whoami returns structured profile, the token never appears in output", async () => {
    const client = await connect({}, { core_webservice_get_site_info: () => SITE_INFO }, "secret-token-xyz");
    const who = await client.callTool({ name: "whoami", arguments: {} });
    expect(who.isError).toBeFalsy();
    expect(who.structuredContent).toMatchObject({ userid: 42, username: "student1", functionCount: 2 });
    expect(JSON.stringify(who)).not.toContain("secret-token-xyz");
  });

  it("annotations reflect tool kind", async () => {
    const client = await connect({}, {});
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.whoami!.annotations?.readOnlyHint).toBe(true);
    expect(byName.logout!.annotations?.readOnlyHint).toBe(false);
    expect(byName.whoami!._meta?.["kntu-moodle/kind"]).toBe("read");
  });

  it("reports the package.json version", async () => {
    const client = await connect({}, {});
    expect(client.getServerVersion()).toMatchObject({ name: "kntu-moodle", version: pkg.version });
  });

  it("MOODLE_TOOLS restricts what exists", async () => {
    const client = await connect({ MOODLE_TOOLS: "auth_status" }, {});
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["auth_status"]);
  });
});

describe("sign-in from secrets.yaml", () => {
  const PASSWORD = "Pa55-word#from-yaml";

  async function withSecrets(
    routes: Parameters<typeof fakeFetch>[0],
    creds = `username: "student1"\n  password: "${PASSWORD}"`,
  ) {
    const dir = await tempHome();
    const file = path.join(dir, "secrets.yaml");
    await writeFile(file, `moodle:\n  ${creds}\n`);
    const tokenCalls: URLSearchParams[] = [];
    const wrapped = Object.fromEntries(
      Object.entries(routes).map(([k, fn]) => [
        k,
        (b: URLSearchParams) => {
          if (k === "/login/token.php") tokenCalls.push(b);
          return fn(b);
        },
      ]),
    );
    const client = await connect({ MOODLE_SECRETS_FILE: file }, wrapped);
    return { client, tokenCalls };
  }

  /** Valid only for the token issued by token.php: anything else is "invalidtoken". */
  const siteInfoFor = (good: string) => (b: URLSearchParams) =>
    b.get("wstoken") === good ? SITE_INFO : { exception: "e", errorcode: "invalidtoken", message: "Invalid token" };

  it("login tool signs in with the stored credentials; password never in args or output", async () => {
    const { client, tokenCalls } = await withSecrets({
      "/login/token.php": () => ({ token: "issued-token-1" }),
      core_webservice_get_site_info: siteInfoFor("issued-token-1"),
    });
    const { tools } = await client.listTools();
    const loginTool = tools.find((t) => t.name === "login")!;
    expect(Object.keys(loginTool.inputSchema.properties ?? {})).toEqual([]); // no password parameter exists

    const r = await client.callTool({ name: "login", arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ signedIn: true, method: "secrets", username: "student1" });
    expect(tokenCalls[0]!.get("password")).toBe(PASSWORD);
    expect(tokenCalls[0]!.get("service")).toBe("moodle_mobile_app");
    expect(JSON.stringify(r)).not.toContain(PASSWORD);

    const status = await client.callTool({ name: "auth_status", arguments: {} });
    expect(status.structuredContent).toMatchObject({ signedIn: true });
  });

  it("read tools re-sign-in automatically when signed out, then succeed", async () => {
    const { client, tokenCalls } = await withSecrets({
      "/login/token.php": () => ({ token: "issued-token-2" }),
      core_webservice_get_site_info: siteInfoFor("issued-token-2"),
    });
    const who = await client.callTool({ name: "whoami", arguments: {} });
    expect(who.isError).toBeFalsy();
    expect(who.structuredContent).toMatchObject({ username: "student1" });
    expect(tokenCalls).toHaveLength(1);
  });

  it("after an explicit logout, no automatic re-login happens", async () => {
    const { client, tokenCalls } = await withSecrets({
      "/login/token.php": () => ({ token: "issued-token-3" }),
      core_webservice_get_site_info: siteInfoFor("issued-token-3"),
    });
    await client.callTool({ name: "login", arguments: {} });
    await client.callTool({ name: "logout", arguments: {} });
    const who = await client.callTool({ name: "whoami", arguments: {} });
    expect(who.isError).toBe(true);
    expect(text(who)).toMatch(/^AUTH_REQUIRED/);
    expect(tokenCalls).toHaveLength(1);

    // An explicit login re-enables it.
    const again = await client.callTool({ name: "login", arguments: {} });
    expect(again.structuredContent).toMatchObject({ signedIn: true, method: "secrets" });
  });

  it("wrong credentials → INVALID_LOGIN with a fix-secrets.yaml hint, password redacted", async () => {
    const { client } = await withSecrets({
      "/login/token.php": () => ({ error: `bad login for ${PASSWORD}`, errorcode: "invalidlogin" }),
    });
    const r = await client.callTool({ name: "login", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^INVALID_LOGIN/);
    expect(text(r)).toContain("secrets.yaml");
    expect(JSON.stringify(r)).not.toContain(PASSWORD);
  });

  it("empty credentials → CREDENTIALS_MISSING without calling Moodle", async () => {
    const { client, tokenCalls } = await withSecrets(
      { "/login/token.php": () => ({ token: "x" }) },
      `username: ""\n  password: ""`,
    );
    const r = await client.callTool({ name: "login", arguments: {} });
    expect(text(r)).toMatch(/^CREDENTIALS_MISSING/);
    expect(tokenCalls).toHaveLength(0);
  });
});
