import { writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Session } from "./auth/session.js";
import { TokenStore } from "./auth/tokenStore.js";
import { ask, askHidden } from "./cli/prompt.js";
import { loadConfig } from "./config.js";
import { createLogger } from "./log.js";
import { MoodleError } from "./moodle/errors.js";
import { SERVER_NAME, createServer } from "./server.js";
import { ALL_TOOLS } from "./tools/index.js";
import { buildManifest } from "./tools/registry.js";

const HELP = `kntu-moodle-mcp: MCP server for the KNTU Moodle (student scope)

Usage:
  kntu-moodle-mcp [serve]          Run the MCP server over stdio (default)
  kntu-moodle-mcp login [-u user]  Sign in (password is prompted, never stored)
  kntu-moodle-mcp login --secrets [file]  Sign in with moodle.username/password from secrets.yaml
                                   (default when MOODLE_SECRETS_FILE is set)
  kntu-moodle-mcp logout           Remove the stored token
  kntu-moodle-mcp status           Show sign-in status
  kntu-moodle-mcp manifest [--out file]  Print the tool manifest (JSON)

Environment: see .env.example (MOODLE_URL, MOODLE_TOKEN, MOODLE_TOOLS, MOODLE_READ_ONLY, …)`;

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      user: { type: "string", short: "u" },
      secrets: { type: "boolean" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0] ?? "serve";
  if (values.help || command === "help") {
    process.stderr.write(HELP + "\n");
    return;
  }

  if (command === "manifest") {
    const json = JSON.stringify(buildManifest(ALL_TOOLS, SERVER_NAME), null, 2) + "\n";
    if (values.out) {
      await writeFile(values.out, json);
      process.stderr.write(`Wrote ${values.out}\n`);
    } else process.stdout.write(json);
    return;
  }

  const config = loadConfig();
  const log = createLogger(config.logLevel);
  const store = new TokenStore(config.home);
  const session = new Session({
    url: config.url,
    envToken: config.envToken,
    store,
    lang: config.lang,
    timeoutMs: config.timeoutMs,
    log,
    secretsFile: values.secrets ? path.resolve(positionals[1] ?? "secrets.yaml") : config.secretsFile,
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
      if (session.secretsFile && !values.user) {
        const info = await session.loginFromSecrets();
        process.stderr.write(
          `Signed in as ${info.fullname} (${info.username}) with credentials from ${session.secretsFile}. ` +
            `Token saved to ${store.location}\n`,
        );
        return;
      }
      const username = values.user ?? (await ask("Username: "));
      const password = await askHidden("Password: ");
      if (!username || !password) throw new Error("Username and password are required.");
      const info = await session.login(username, password);
      process.stderr.write(`Signed in as ${info.fullname} (${info.username}). Token saved to ${store.location}\n`);
      return;
    }
    case "logout": {
      const r = await session.logout();
      process.stderr.write((r.removed ? "Stored token removed." : "No stored token.") + (r.note ? `\n${r.note}` : "") + "\n");
      return;
    }
    case "status": {
      const s = await session.status();
      process.stderr.write(
        s.signedIn
          ? `Signed in to ${s.url} as ${s.fullname} (${s.username}); token from ${s.tokenSource}\n`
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
  const msg = err instanceof MoodleError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);
  process.stderr.write(`Error: ${msg}\n`);
  process.exitCode = 1;
});
