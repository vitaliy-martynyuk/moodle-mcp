import path from "node:path";
import { describe, expect, it } from "vitest";

type PR = Record<string, unknown>;
const lib = (await import(path.resolve(__dirname, "../../plugins/github/lib/github.mjs"))) as {
  mergeEligibility: (pr: PR) => { ok: boolean; problems: string[] };
  parseMergeCommit: (s: string, b?: string) => { number: number; branch: string; title: string } | null;
  suggestVersion: (current: string, titles: string[]) => string;
  releaseNotes: (prs: { number: number; title: string }[]) => string;
  ensureBody: (b: string) => string;
  ATTRIBUTION: string;
};

const green = [{ name: "verify", conclusion: "SUCCESS", status: "COMPLETED" }];
const base: PR = {
  state: "OPEN",
  isDraft: false,
  baseRefName: "develop",
  headRefName: "feature/x",
  mergeable: "MERGEABLE",
  statusCheckRollup: green,
};

describe("mergeEligibility", () => {
  it("accepts a green, mergeable feature → develop PR and the develop → main release", () => {
    expect(lib.mergeEligibility(base)).toEqual({ ok: true, problems: [] });
    expect(lib.mergeEligibility({ ...base, baseRefName: "main", headRefName: "develop" }).ok).toBe(true);
  });

  it.each([
    [{ statusCheckRollup: [] }, /no CI checks/],
    [{ statusCheckRollup: [{ name: "verify", conclusion: "FAILURE" }] }, /"verify" is failure/],
    [{ statusCheckRollup: [{ name: "verify", conclusion: "", status: "IN_PROGRESS" }] }, /in_progress/],
    [{ mergeable: "CONFLICTING" }, /conflicts/],
    [{ mergeable: "UNKNOWN" }, /hasn't confirmed/],
    [{ isDraft: true }, /draft/],
    [{ state: "CLOSED" }, /closed/],
    [{ baseRefName: "main", headRefName: "feature/x" }, /only develop may be merged into main/],
    [{ headRefName: "main" }, /main is never merged/],
    [{ baseRefName: "release" }, /unexpected base/],
  ])("refuses %j", (patch, re) => {
    const r = lib.mergeEligibility({ ...base, ...patch });
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(re);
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
