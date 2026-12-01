import type { LogLevel } from "./config.js";

const ORDER: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };

/** Values that must never reach a log line, error message or tool output. */
const secrets = new Set<string>();

export function registerSecret(value: string | undefined | null): void {
  if (value && value.length >= 6) secrets.add(value);
}

/** Masks known secrets and anything that looks like a token/password query or form param. */
export function redact(text: string): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join("***");
  return out.replace(/((?:ws)?token|privatetoken|password)=([^&\s"']+)/gi, "$1=***");
}

export interface Logger {
  error(msg: string, extra?: unknown): void;
  warn(msg: string, extra?: unknown): void;
  info(msg: string, extra?: unknown): void;
  debug(msg: string, extra?: unknown): void;
}

/**
 * Logs to stderr only: stdout is the MCP JSON-RPC channel when serving over stdio.
 */
export function createLogger(level: LogLevel): Logger {
  const write = (lvl: LogLevel, msg: string, extra?: unknown) => {
    if (ORDER[lvl] > ORDER[level]) return;
    let line = `[kntu-moodle] ${lvl.toUpperCase()} ${msg}`;
    if (extra !== undefined) {
      const detail = extra instanceof Error ? extra.message : safeJson(extra);
      line += ` ${detail}`;
    }
    process.stderr.write(`${redact(line)}\n`);
  };
  return {
    error: (m, x) => write("error", m, x),
    warn: (m, x) => write("warn", m, x),
    info: (m, x) => write("info", m, x),
    debug: (m, x) => write("debug", m, x),
  };
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
