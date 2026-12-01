import { writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Session } from "./auth/session.js";
import { TokenStore } from "./auth/tokenStore.js";
import { loadConfig } from "./config.js";
import { createLogger } from "./log.js";
import { MoodleError } from "./moodle/errors.js";
import { createServer, SERVER_NAME } from "./server.js";
import { ALL_TOOLS } from "./tools/index.js";
import { buildManifest } from "./tools/registry.js";

const HELP = `kntu-moodle-mcp: MCP server for the KNTU Moodle (student scope)

Usage:
  kntu-moodle-mcp [serve]          Run the MCP server over stdio (default)
  kntu-moodle-mcp login [--secrets file]
                                   Sign in with moodle.username/password from the secrets file
                                   (--secrets > MOODLE_SECRETS_FILE > ./secrets.yaml)
  kntu-moodle-mcp logout           Remove the stored token
  kntu-moodle-mcp status           Show sign-in status
  kntu-moodle-mcp manifest [--out file]  Print the tool manifest (JSON)

Environment: see .env.example (MOODLE_URL, MOODLE_SECRETS_FILE, MOODLE_TOOLS, MOODLE_READ_ONLY, …)`;

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      secrets: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0] ?? "serve";
  if (values.help || command === "help") {
    process.stderr.write(`${HELP}\n`);
    return;
  }

  if (command === "manifest") {
    const json = `${JSON.stringify(buildManifest(ALL_TOOLS, SERVER_NAME), null, 2)}\n`;
    if (values.out) {
      await writeFile(values.out, json);
      process.stderr.write(`Wrote ${values.out}\n`);
    } else process.stdout.write(json);
    return;
  }

  const config = loadConfig();
  const log = createLogger(config.logLevel);
  const store = new TokenStore(config.home);
  // The server reads a secrets file only when explicitly configured. The CLI login also falls back to ./secrets.yaml.
  const secretsFile = values.secrets
    ? path.resolve(values.secrets)
    : (config.secretsFile ?? (command === "login" ? path.resolve("secrets.yaml") : undefined));
  const session = new Session({
    url: config.url,
    store,
    secretsFile,
    lang: config.lang,
    timeoutMs: config.timeoutMs,
    log,
  });
  await session.init();

  switch (command) {
    case "serve": {
      const server = await createServer({ config, session, log });
      await server.connect(new StdioServerTransport());
      return;
    }
    case "login": {
      process.stderr.write(`Sign in to ${config.url}\n`);
      const info = await session.login();
      process.stderr.write(
        `Signed in as ${info.fullname} (${info.username}) with credentials from ${session.secretsFile}. ` +
          `Token saved to ${store.location}\n`,
      );
      return;
    }
    case "logout": {
      const r = await session.logout();
      process.stderr.write(`${r.removed ? "Stored token removed." : "No stored token."}\n`);
      return;
    }
    case "status": {
      const s = await session.status();
      process.stderr.write(
        s.signedIn
          ? `Signed in to ${s.url} as ${s.fullname} (${s.username})\n`
          : `Not signed in to ${s.url}: ${s.reason}\n`,
      );
      if (!s.signedIn) process.exitCode = 1;
      return;
    }
    default:
      process.stderr.write(`Unknown command: ${command}\n\n${HELP}\n`);
      process.exitCode = 2;
  }
}

main().catch((err: unknown) => {
  const msg =
    err instanceof MoodleError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);
  process.stderr.write(`Error: ${msg}\n`);
  process.exitCode = 1;
});
