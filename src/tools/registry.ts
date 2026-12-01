import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import type { Session } from "../auth/session.js";
import type { Config } from "../config.js";
import { type Logger, redact } from "../log.js";
import { MoodleError } from "../moodle/errors.js";

/**
 * read  – only reads from Moodle.
 * write – changes something in Moodle. Must go through the write guard (user confirmation), never pre-approved.
 * auth  – manages the local sign-in state (token), no Moodle data changes.
 */
export type ToolKind = "read" | "write" | "auth";

export interface ToolContext {
  session: Session;
  config: Config;
  log: Logger;
  server: McpServer;
}

export interface ToolOutput<O> {
  /** Compact Markdown for the model. */
  text: string;
  /** Typed data, validated against outputSchema. */
  data: O;
}

export interface ToolDefinition<I extends z.ZodRawShape = z.ZodRawShape, O extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  /** Written for the model: when to use it, what it returns. */
  description: string;
  kind: ToolKind;
  /** Moodle WS functions this tool needs. The tool is hidden if the token can't call them all. */
  wsFunctions: readonly string[];
  inputSchema: I;
  outputSchema: O;
  /** Extra annotations. readOnlyHint/openWorldHint defaults are derived from `kind`. */
  annotations?: Omit<ToolAnnotations, "title">;
  handler: (args: z.infer<z.ZodObject<I>>, ctx: ToolContext) => Promise<ToolOutput<z.infer<z.ZodObject<O>>>>;
}

/** Identity helper that keeps input/output types tied to the schemas. */
export function defineTool<I extends z.ZodRawShape, O extends z.ZodRawShape>(
  def: ToolDefinition<I, O>,
): ToolDefinition<I, O> {
  return def;
}

// Tool definitions are stored heterogeneously; the precise types are enforced at definition time.
// biome-ignore lint/suspicious/noExplicitAny: heterogeneous registry; types are checked in defineTool()
export type AnyToolDefinition = ToolDefinition<any, any>;

export function defaultAnnotations(def: AnyToolDefinition): ToolAnnotations {
  return {
    title: def.title,
    readOnlyHint: def.kind === "read",
    destructiveHint: def.kind === "write" ? false : undefined,
    openWorldHint: def.kind !== "auth",
    ...def.annotations,
  };
}

export interface FilterInput {
  allowlist: Set<string> | null;
  readOnly: boolean;
  /** WS functions the token may call; null = unknown (signed out), don't filter on it. */
  availableFunctions: Set<string> | null;
}

export interface FilterResult {
  enabled: AnyToolDefinition[];
  skipped: { name: string; reason: string }[];
}

/** Decides which tools are exposed. Hidden tools don't exist for the client at all. */
export function filterTools(tools: readonly AnyToolDefinition[], f: FilterInput): FilterResult {
  const enabled: AnyToolDefinition[] = [];
  const skipped: FilterResult["skipped"] = [];
  for (const t of tools) {
    if (f.allowlist && !f.allowlist.has(t.name)) {
      skipped.push({ name: t.name, reason: "not in MOODLE_TOOLS" });
    } else if (f.readOnly && t.kind === "write") {
      skipped.push({ name: t.name, reason: "MOODLE_READ_ONLY" });
    } else if (f.availableFunctions && t.wsFunctions.some((fn) => !f.availableFunctions?.has(fn))) {
      const missing = t.wsFunctions.filter((fn) => !f.availableFunctions?.has(fn));
      skipped.push({ name: t.name, reason: `token lacks ${missing.join(", ")}` });
    } else {
      enabled.push(t);
    }
  }
  return { enabled, skipped };
}

export function registerTools(
  server: McpServer,
  tools: readonly AnyToolDefinition[],
  ctx: Omit<ToolContext, "server">,
): void {
  const full: ToolContext = { ...ctx, server };
  for (const def of tools) {
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: def.description,
        inputSchema: def.inputSchema,
        outputSchema: def.outputSchema,
        annotations: defaultAnnotations(def),
        _meta: { "kntu-moodle/kind": def.kind },
      },
      // The SDK has already validated args against inputSchema.
      (async (args: unknown) => runTool(def, args, full)) as never,
    );
  }
}

export async function runTool(def: AnyToolDefinition, args: unknown, ctx: ToolContext): Promise<CallToolResult> {
  const call = () => def.handler((args ?? {}) as Record<string, unknown>, ctx);
  try {
    await ctx.session.refresh();
    let out: ToolOutput<unknown>;
    try {
      out = await call();
    } catch (err) {
      // Token missing/expired and credentials are configured: sign in once, transparently, then retry.
      // Auth tools handle sign-in themselves, and an explicit logout disables this.
      if (
        !(err instanceof MoodleError) ||
        err.code !== "AUTH_REQUIRED" ||
        def.kind === "auth" ||
        !ctx.session.canAutoLogin
      ) {
        throw err;
      }
      ctx.log.info(`${def.name}: session not valid, re-signing in from the secrets file`);
      await ctx.session.login();
      out = await call();
    }
    return {
      content: [{ type: "text", text: redact(out.text) }],
      structuredContent: out.data as Record<string, unknown>,
    };
  } catch (err) {
    return toolError(err, def.name, ctx.log);
  }
}

const NEXT_STEP: Partial<Record<string, string>> = {
  AUTH_REQUIRED: "run the `moodle:login` skill (login tool)",
  CREDENTIALS_MISSING:
    "the user must fill in moodle.username and moodle.password in secrets.yaml (MOODLE_SECRETS_FILE must point at it)",
  INVALID_LOGIN: "the user must correct moodle.username / moodle.password in secrets.yaml (or the account is locked)",
};

/** Errors are returned to the model (isError) with a stable code it can act on, never thrown. */
export function toolError(err: unknown, tool: string, log: Logger): CallToolResult {
  const e =
    err instanceof MoodleError
      ? err
      : new MoodleError("MOODLE_ERROR", err instanceof Error ? err.message : String(err));
  if (!(err instanceof MoodleError)) log.error(`tool ${tool} failed unexpectedly`, err);
  const step = NEXT_STEP[e.code];
  const hint = step ? `\nNext step: ${step}.` : "";
  return {
    isError: true,
    content: [{ type: "text", text: redact(`${e.code}: ${e.message}${hint}`) }],
    _meta: { "kntu-moodle/error": { code: e.code, moodleCode: e.moodleCode ?? null } },
  };
}

/** Machine-readable description of every tool, for skills/agents/permissions generation. */
export function buildManifest(tools: readonly AnyToolDefinition[], serverName: string) {
  return {
    server: serverName,
    tools: tools.map((t) => ({
      name: t.name,
      claudeName: `mcp__${serverName}__${t.name}`,
      title: t.title,
      kind: t.kind,
      wsFunctions: [...t.wsFunctions],
    })),
  };
}
