import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const SKILL_DIR = path.resolve(__dirname, "../../plugins/tooling/skills/sync-secrets");
type SyncResult = {
  text: string;
  created: boolean;
  changed: boolean;
  added: string[];
  toFill: string[];
  unknown: string[];
};
const modulePath = path.join(SKILL_DIR, "sync.mjs");
const { syncSecrets } = (await import(modulePath)) as {
  syncSecrets: (schema: string, existing: string | null) => SyncResult;
};

const SCHEMA = `
moodle:
  description: Moodle account.
  fields:
    username: { description: Login., usedBy: x }
    password: { description: Password., usedBy: x }
github:
  description: GitHub.
  fields:
    readToken: { description: Read PAT., usedBy: y }
`;

describe("syncSecrets", () => {
  it("creates a full file with empty quoted placeholders and comments", () => {
    const r = syncSecrets(SCHEMA, null);
    expect(r.created).toBe(true);
    expect(r.added).toEqual(["moodle.username", "moodle.password", "github.readToken"]);
    expect(parse(r.text)).toEqual({ moodle: { username: "", password: "" }, github: { readToken: "" } });
    expect(r.text).toContain('username: ""');
    expect(r.text).toContain("# Login.");
    expect(r.text).toContain("GITIGNORED");
  });

  it("adds only missing fields; never changes filled values, comments or quoting", () => {
    const existing = `# my own note
moodle:
  username: 's123'   # keep this comment
  password: "p#ss: x"
`;
    const r = syncSecrets(SCHEMA, existing);
    expect(r.added).toEqual(["github.readToken"]);
    expect(r.toFill).toEqual(["github.readToken"]);
    expect(r.text.startsWith(existing.trimEnd())).toBe(true); // original text preserved verbatim
    expect(parse(r.text)).toEqual({ moodle: { username: "s123", password: "p#ss: x" }, github: { readToken: "" } });
  });

  it("is idempotent: a second run changes nothing", () => {
    const first = syncSecrets(SCHEMA, null).text;
    const second = syncSecrets(SCHEMA, first);
    expect(second.changed).toBe(false);
    expect(second.text).toBe(first);
    expect(second.added).toEqual([]);
  });

  it("keeps and reports keys that aren't in the schema", () => {
    const r = syncSecrets(SCHEMA, `moodle:\n  username: "a"\n  password: "b"\n  legacy: "keep-me"\nold:\n  x: "1"\n`);
    expect(r.unknown).toEqual(["moodle.legacy", "old"]);
    expect(parse(r.text).moodle.legacy).toBe("keep-me");
    expect(parse(r.text).old).toEqual({ x: "1" });
  });

  it("reports empty existing values as to-fill without touching them", () => {
    const r = syncSecrets(SCHEMA, `moodle:\n  username: ""\n  password: "x"\ngithub:\n  readToken: ""\n`);
    expect(r.changed).toBe(false);
    expect(r.toFill).toEqual(["moodle.username", "github.readToken"]);
  });

  it("refuses invalid YAML without echoing its content", () => {
    expect(() => syncSecrets(SCHEMA, `moodle:\n  password: "SECRETVALUE\n  x: [\n`)).toThrow(/not valid YAML/);
    try {
      syncSecrets(SCHEMA, `moodle:\n  password: "SECRETVALUE\n  x: [\n`);
    } catch (e) {
      expect((e as Error).message).not.toContain("SECRETVALUE");
    }
  });

  it("refuses to overwrite a section that isn't a mapping", () => {
    expect(() => syncSecrets(SCHEMA, `moodle: "oops"\n`)).toThrow(/not a mapping/);
  });

  it("inserts into the right section, matching its indentation, without touching the next one", () => {
    const existing = `moodle:\n    username: "u"   # four-space indent\ngithub:\n    readToken: "r"\n`;
    const r = syncSecrets(SCHEMA, existing);
    expect(r.added).toEqual(["moodle.password"]);
    expect(r.text).toBe(
      `moodle:\n    username: "u"   # four-space indent\n    # Password.\n    password: ""\ngithub:\n    readToken: "r"\n`,
    );
  });

  it("fills a section that has a key but no value", () => {
    const r = syncSecrets(SCHEMA, `moodle:\ngithub:\n  readToken: "r"\n`);
    expect(parse(r.text)).toEqual({ moodle: { username: "", password: "" }, github: { readToken: "r" } });
  });

  it("keeps CRLF line endings and handles a missing trailing newline", () => {
    const r = syncSecrets(SCHEMA, `moodle:\r\n  username: "u"\r\n  password: "p"`);
    expect(r.text.startsWith(`moodle:\r\n  username: "u"\r\n  password: "p"\r\n`)).toBe(true);
    expect(r.text.replace(/\r\n/g, "")).not.toContain("\n");
    expect(parse(r.text)).toEqual({ moodle: { username: "u", password: "p" }, github: { readToken: "" } });
  });

  it("the skill files are committable (not gitignored) while secrets.yaml is ignored", () => {
    const ignored = (p: string) =>
      spawnSync("git", ["check-ignore", "-q", p], { cwd: path.resolve(__dirname, "../..") }).status === 0;
    for (const f of ["SKILL.md", "sync.mjs", "secrets.schema.yaml"]) {
      expect(ignored(`plugins/tooling/skills/sync-secrets/${f}`), `${f} must not be gitignored`).toBe(false);
    }
    expect(ignored("secrets.yaml")).toBe(true);
  });

  it("the committed schema covers every key the code reads", async () => {
    const schema = parse(await readFile(path.join(SKILL_DIR, "secrets.schema.yaml"), "utf8"));
    expect(Object.keys(schema.moodle.fields)).toEqual(expect.arrayContaining(["username", "password"]));
    expect(Object.keys(schema.github.fields)).toEqual(expect.arrayContaining(["readToken", "writeToken"]));
  });
});
