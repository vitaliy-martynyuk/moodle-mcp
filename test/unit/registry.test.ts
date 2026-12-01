import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ALL_TOOLS } from "../../src/tools/index.js";
import { buildManifest, defaultAnnotations, defineTool, filterTools } from "../../src/tools/registry.js";

const mk = (name: string, kind: "read" | "write" | "auth", wsFunctions: string[] = []) =>
  defineTool({
    name,
    title: name,
    description: name,
    kind,
    wsFunctions,
    inputSchema: {},
    outputSchema: { ok: z.boolean() },
    handler: async () => ({ text: "", data: { ok: true } }),
  });

const tools = [mk("r", "read", ["fn_a"]), mk("w", "write", ["fn_b"]), mk("a", "auth")];

describe("filterTools", () => {
  it("applies the MOODLE_TOOLS allowlist", () => {
    const r = filterTools(tools, { allowlist: new Set(["r"]), readOnly: false, availableFunctions: null });
    expect(r.enabled.map((t) => t.name)).toEqual(["r"]);
  });

  it("hides write tools in read-only mode", () => {
    const r = filterTools(tools, { allowlist: null, readOnly: true, availableFunctions: null });
    expect(r.enabled.map((t) => t.name)).toEqual(["r", "a"]);
  });

  it("hides tools whose WS functions the token cannot call", () => {
    const r = filterTools(tools, { allowlist: null, readOnly: false, availableFunctions: new Set(["fn_a"]) });
    expect(r.enabled.map((t) => t.name)).toEqual(["r", "a"]);
    expect(r.skipped[0]).toMatchObject({ name: "w", reason: "token lacks fn_b" });
  });
});

describe("annotations and manifest", () => {
  it("derives readOnlyHint from kind", () => {
    expect(defaultAnnotations(tools[0]!).readOnlyHint).toBe(true);
    expect(defaultAnnotations(tools[1]!).readOnlyHint).toBe(false);
  });

  it("manifest lists claude-qualified names and kinds", () => {
    const m = buildManifest(ALL_TOOLS, "kntu-moodle");
    expect(m.tools.map((t) => t.name)).toEqual(["auth_status", "login", "logout", "whoami"]);
    expect(m.tools[3]).toMatchObject({ claudeName: "mcp__kntu-moodle__whoami", kind: "read" });
  });

  it("tool names are unique snake_case", () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[a-z][a-z0-9_]*$/);
  });
});
