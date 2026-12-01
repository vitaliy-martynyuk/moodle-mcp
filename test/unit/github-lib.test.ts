import path from "node:path";
import { describe, expect, it } from "vitest";

type PR = Record<string, unknown>;
const lib = (await import(path.resolve(__dirname, "../../plugins/github/lib/github.mjs"))) as {
  mergeEligibility: (pr: PR, checks?: { name: string; state: string }[]) => { ok: boolean; problems: string[] };
  summarizeChecks: (runs: PR[], statuses?: PR[]) => { name: string; state: string }[];
  parseMergeCommit: (s: string, b?: string) => { number: number; branch: string; title: string } | null;
  suggestVersion: (current: string, titles: string[]) => string;
  releaseNotes: (prs: { number: number; title: string }[]) => string;
  ensureBody: (b: string) => string;
  isNewerVersion: (a: string, b: string) => boolean;
  setPackageVersion: (text: string, v: string) => string;
  setLockVersion: (text: string, v: string) => string;
  isReleaseBump: (title: string) => boolean;
  ATTRIBUTION: string;
};

const green = [{ name: "verify", state: "SUCCESS" }];
const base: PR = {
  state: "OPEN",
  isDraft: false,
  baseRefName: "develop",
  headRefName: "feature/x",
  mergeable: "MERGEABLE",
};

describe("mergeEligibility", () => {
  it("accepts a green, mergeable feature → develop PR and the develop → main release", () => {
    expect(lib.mergeEligibility(base, green)).toEqual({ ok: true, problems: [] });
    expect(lib.mergeEligibility({ ...base, baseRefName: "main", headRefName: "develop" }, green).ok).toBe(true);
  });

  it.each([
    [{ mergeable: "CONFLICTING" }, /conflicts/],
    [{ mergeable: "UNKNOWN" }, /hasn't confirmed/],
    [{ isDraft: true }, /draft/],
    [{ state: "CLOSED" }, /closed/],
    [{ baseRefName: "main", headRefName: "feature/x" }, /only develop may be merged into main/],
    [{ headRefName: "main" }, /main is never merged/],
    [{ baseRefName: "release" }, /unexpected base/],
  ])("refuses %j", (patch, re) => {
    const r = lib.mergeEligibility({ ...base, ...patch }, green);
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(re);
  });
});

describe("CI checks", () => {
  it("refuses missing, failing or running CI", () => {
    expect(lib.mergeEligibility(base, []).problems.join(" ")).toMatch(/no CI checks/);
    expect(lib.mergeEligibility(base, [{ name: "verify", state: "FAILURE" }]).problems.join(" ")).toMatch(
      /"verify" is failure/,
    );
    expect(lib.mergeEligibility(base, [{ name: "verify", state: "IN_PROGRESS" }]).problems.join(" ")).toMatch(
      /in_progress/,
    );
  });

  it("summarizes the latest run per workflow plus commit statuses", () => {
    const runs = [
      { name: "verify", status: "completed", conclusion: "success" },
      { name: "verify", status: "completed", conclusion: "failure" }, // older run: ignored
      { name: "other", status: "in_progress", conclusion: null },
    ];
    expect(lib.summarizeChecks(runs, [{ context: "ext", state: "pending" }])).toEqual([
      { name: "verify", state: "SUCCESS" },
      { name: "other", state: "IN_PROGRESS" },
      { name: "ext", state: "PENDING" },
    ]);
  });
});

describe("release helpers", () => {
  it("parses GitHub merge commits", () => {
    expect(
      lib.parseMergeCommit("Merge pull request #12 from me/feature/moodle-courses", "\nfeat: add courses\n"),
    ).toEqual({
      number: 12,
      branch: "feature/moodle-courses",
      title: "feat: add courses",
    });
    expect(lib.parseMergeCommit("feat: direct commit")).toBeNull();
  });

  it("suggests versions from PR titles", () => {
    expect(lib.suggestVersion("0.1.0", ["fix: a", "docs: b"])).toBe("0.1.1");
    expect(lib.suggestVersion("0.1.3", ["fix: a", "feat: b"])).toBe("0.2.0");
    expect(lib.suggestVersion("0.4.2", ["feat!: break"])).toBe("0.5.0");
    expect(lib.suggestVersion("1.4.2", ["feat(x)!: break"])).toBe("2.0.0");
  });

  it("groups release notes by type", () => {
    const notes = lib.releaseNotes([
      { number: 3, title: "fix: token refresh" },
      { number: 1, title: "feat: courses" },
      { number: 2, title: "chore: deps" },
    ]);
    expect(notes).toBe(
      "### Features\n- feat: courses (#1)\n\n### Fixes\n- fix: token refresh (#3)\n\n### Other\n- chore: deps (#2)",
    );
  });

  it("appends the attribution once", () => {
    const once = lib.ensureBody("## Summary\n- x\n");
    expect(once.endsWith(`${lib.ATTRIBUTION}\n`)).toBe(true);
    expect(lib.ensureBody(once)).toBe(once);
  });
});

describe("versioning", () => {
  it("accepts only strictly newer X.Y.Z versions", () => {
    expect(lib.isNewerVersion("0.1.0", "0.2.0")).toBe(true);
    expect(lib.isNewerVersion("0.1.9", "0.1.10")).toBe(true);
    expect(lib.isNewerVersion("0.2.0", "0.2.0")).toBe(false);
    expect(lib.isNewerVersion("0.2.0", "0.1.9")).toBe(false);
    expect(lib.isNewerVersion("0.1.0", "v0.2.0")).toBe(false);
    expect(lib.isNewerVersion("0.1.0", "0.2")).toBe(false);
  });

  it("sets the version in package.json and package-lock.json only", () => {
    const pkg = JSON.stringify({ name: "x", version: "0.1.0", dependencies: { a: "1" } }, null, 2);
    expect(JSON.parse(lib.setPackageVersion(pkg, "0.2.0"))).toEqual({
      name: "x",
      version: "0.2.0",
      dependencies: { a: "1" },
    });
    const lock = JSON.stringify({
      version: "0.1.0",
      packages: { "": { version: "0.1.0" }, "node_modules/a": { version: "1.0.0" } },
    });
    const out = JSON.parse(lib.setLockVersion(lock, "0.2.0"));
    expect(out.version).toBe("0.2.0");
    expect(out.packages[""].version).toBe("0.2.0");
    expect(out.packages["node_modules/a"].version).toBe("1.0.0");
  });

  it("keeps version-bump PRs out of the release notes", () => {
    expect(lib.isReleaseBump("chore(release): v0.2.0")).toBe(true);
    expect(lib.isReleaseBump("chore: deps")).toBe(false);
    expect(
      lib.releaseNotes([
        { number: 2, title: "chore(release): v0.2.0" },
        { number: 1, title: "feat: x" },
      ]),
    ).toBe("### Features\n- feat: x (#1)");
  });
});
