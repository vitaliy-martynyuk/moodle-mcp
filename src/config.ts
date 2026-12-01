import os from "node:os";
import path from "node:path";
import { z } from "zod";

const boolish = z
  .string()
  .optional()
  .transform((v) => ["1", "true", "yes", "on"].includes((v ?? "").trim().toLowerCase()));

const EnvSchema = z.object({
  MOODLE_URL: z.string().url().default("https://mdl.kntu.net.ua"),
  MOODLE_TOKEN: z.string().optional(),
  MOODLE_TOOLS: z.string().optional(),
  MOODLE_READ_ONLY: boolish,
  MOODLE_LANG: z.string().optional(),
  MOODLE_HOME: z.string().optional(),
  MOODLE_LOG_LEVEL: z.enum(["error", "warn", "info", "debug"]).default("info"),
  MOODLE_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  MOODLE_SECRETS_FILE: z.string().optional(),
});

export type LogLevel = "error" | "warn" | "info" | "debug";

export interface Config {
  /** Site root without trailing slash, e.g. https://mdl.kntu.net.ua */
  url: string;
  /** Token from env (takes precedence over the token store). */
  envToken: string | undefined;
  /** null = all tools allowed; otherwise an explicit allowlist of tool names. */
  toolAllowlist: Set<string> | null;
  readOnly: boolean;
  lang: string | undefined;
  /** Directory for token store, audit log, etc. */
  home: string;
  /**
   * Absolute path of a secrets.yaml holding moodle.username/password, enabling automatic sign-in.
   * Unset = credentials are never read from disk (the default for an npm install).
   */
  secretsFile: string | undefined;
  logLevel: LogLevel;
  timeoutMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty strings as unset so a blank line in .env doesn't break validation.
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([k, v]) => k.startsWith("MOODLE_") && v !== undefined && v.trim() !== ""),
  );
  const e = EnvSchema.parse(cleaned);

  const tools = e.MOODLE_TOOLS?.trim();
  const toolAllowlist =
    !tools || tools === "*"
      ? null
      : new Set(
          tools
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
        );

  return {
    url: e.MOODLE_URL.replace(/\/+$/, ""),
    envToken: e.MOODLE_TOKEN?.trim() || undefined,
    toolAllowlist,
    readOnly: e.MOODLE_READ_ONLY,
    lang: e.MOODLE_LANG,
    home: e.MOODLE_HOME ? path.resolve(e.MOODLE_HOME) : path.join(os.homedir(), ".kntu-moodle-mcp"),
    logLevel: e.MOODLE_LOG_LEVEL,
    timeoutMs: e.MOODLE_TIMEOUT_MS,
    secretsFile: e.MOODLE_SECRETS_FILE ? path.resolve(e.MOODLE_SECRETS_FILE) : undefined,
  };
}
