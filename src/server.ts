import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import pkg from "../package.json" with { type: "json" };
import type { Session } from "./auth/session.js";
import type { Config } from "./config.js";
import type { Logger } from "./log.js";
import { ALL_TOOLS } from "./tools/index.js";
import { type AnyToolDefinition, filterTools, registerTools } from "./tools/registry.js";

export const SERVER_NAME = "kntu-moodle";
/** Single source of truth: package.json (bumped by /github:release --bump). */
export const SERVER_VERSION: string = pkg.version;

export interface CreateServerOptions {
  config: Config;
  session: Session;
  log: Logger;
  /** Override the tool set (tests). */
  tools?: readonly AnyToolDefinition[];
}

/**
 * Builds the MCP server with the tools allowed by config and the token's capabilities.
 * The session must already be initialised.
 */
export async function createServer({
  config,
  session,
  log,
  tools = ALL_TOOLS,
}: CreateServerOptions): Promise<McpServer> {
  let availableFunctions: Set<string> | null = null;
  if (session.hasToken()) {
    try {
      availableFunctions = await session.availableFunctions();
    } catch (err) {
      // Signed out or offline: expose tools anyway, and they will report AUTH_REQUIRED or NETWORK_ERROR when called.
      log.warn("could not load site info at startup; tools will not be filtered by token capabilities", err);
    }
  }

  const { enabled, skipped } = filterTools(tools, {
    allowlist: config.toolAllowlist,
    readOnly: config.readOnly,
    availableFunctions,
  });
  for (const s of skipped) log.debug(`tool ${s.name} hidden: ${s.reason}`);

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        "Tools for the KNTU Moodle (mdl.kntu.net.ua), acting as the signed-in student. " +
        "If a tool returns AUTH_REQUIRED, use the moodle:login skill (auth_status / login). " +
        "Content is mostly in Ukrainian.",
    },
  );
  registerTools(server, enabled, { session, config, log });
  log.info(`ready: ${enabled.length} tools (${enabled.map((t) => t.name).join(", ")})`);
  return server;
}
