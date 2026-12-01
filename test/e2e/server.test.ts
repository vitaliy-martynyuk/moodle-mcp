import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { Session } from "../../src/auth/session.js";
import { TokenStore } from "../../src/auth/tokenStore.js";
import { loadConfig } from "../../src/config.js";
import { createServer } from "../../src/server.js";
import { SITE_INFO, fakeFetch, silentLog, tempHome } from "../helpers.js";

async function connect(env: Record<string, string>, routes: Parameters<typeof fakeFetch>[0]) {
  const home = await tempHome();
  const config = loadConfig({ MOODLE_URL: "https://mdl.example.test", MOODLE_HOME: home, ...env });
  const { fetch } = fakeFetch(routes);
  const session = new Session({ url: config.url, envToken: config.envToken, store: new TokenStore(home), log: silentLog, fetch });
  await session.init();
  const server = await createServer({ config, session, log: silentLog });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const text = (r: unknown) => ((r as { content: { text: string }[] }).content)[0]!.text;

describe("MCP server (in-memory)", () => {
  it("signed out: lists auth tools, auth_status explains how to sign in, whoami says AUTH_REQUIRED", async () => {
    const client = await connect({}, {});
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["auth_status", "login", "logout", "whoami"]);

    const status = await client.callTool({ name: "auth_status", arguments: {} });
    expect(status.isError).toBeFalsy();
    expect(status.structuredContent).toMatchObject({ signedIn: false, tokenSource: "none" });
    expect(text(status)).toContain("kntu-moodle-mcp login");

    const who = await client.callTool({ name: "whoami", arguments: {} });
    expect(who.isError).toBe(true);
    expect(text(who)).toMatch(/^AUTH_REQUIRED/);
    expect(text(who)).toContain("moodle-login");
  });

  it("signed in: whoami returns structured profile, the token never appears in output", async () => {
    const client = await connect({ MOODLE_TOKEN: "secret-token-xyz" }, { core_webservice_get_site_info: () => SITE_INFO });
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

  it("MOODLE_TOOLS restricts what exists", async () => {
    const client = await connect({ MOODLE_TOOLS: "auth_status" }, {});
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["auth_status"]);
  });
});
