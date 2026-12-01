import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
type Finding = { file: string; line: number; rule: string };
const { scanText } = (await import(path.join(root, "scripts/gate/secret-scan.mjs"))) as {
  scanText: (text: string, file: string, literals?: { key: string; value: string }[]) => Finding[];
};
const { checkMessage } = (await import(path.join(root, "scripts/gate/commit-msg.mjs"))) as {
  checkMessage: (m: string) => string[];
};
type Decision = { decision: "deny"; reason: string } | null;
const { decide, decideFile } = (await import(path.join(root, ".claude/hooks/guard-git.mjs"))) as {
  decide: (cmd: string, branch?: string, hasTicket?: (pr: number) => boolean) => Decision;
  decideFile: (p: string) => Decision;
};
const { requestedMerge } = (await import(path.join(root, ".claude/hooks/merge-ticket.mjs"))) as {
  requestedMerge: (prompt: string) => number | null;
};

// Built at runtime so no literal token-shaped string lives in the repo (the scanner checks tracked files).
const fakePat = ["github", "pat", "11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz"].join("_");
const fakeGhp = `${"gh"}p_${"a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"}`;

describe("secret-scan: scanText", () => {
  it("flags GitHub tokens and reports line + rule, never the value", () => {
    const f = scanText(`const a = 1;\nconst t = "${fakePat}";\nconst u = "${fakeGhp}";\n`, "src/x.ts");
    expect(f).toEqual([
      { file: "src/x.ts", line: 2, rule: "github-fine-grained-token" },
      { file: "src/x.ts", line: 3, rule: "github-token" },
    ]);
    expect(JSON.stringify(f)).not.toContain(fakePat);
  });

  it("flags a 32-hex Moodle wstoken and private keys", () => {
    const f = scanText(`?wstoken=${"0123456789abcdef".repeat(2)}\n-----BEGIN ${"RSA"} PRIVATE KEY-----\n`, "a.txt");
    expect(f.map((x) => x.rule)).toEqual(["moodle-wstoken", "private-key"]);
  });

  it("flags filled YAML passwords only in YAML files, and ignores empty ones", () => {
    expect(scanText('moodle:\n  password: "hunter22"\n', "conf.yaml")[0]?.rule).toBe("yaml-password");
    expect(scanText('moodle:\n  password: ""\n', "conf.yaml")).toEqual([]);
    expect(scanText('  password: "hunter22"', "notes.ts")).toEqual([]);
  });

  it("catches literal secrets.yaml values in any format and honours the allow marker", () => {
    const literals = [{ key: "moodle.password", value: "Totally-Unique-Pw-42" }];
    expect(scanText("x Totally-Unique-Pw-42 y", "README.md", literals)).toEqual([
      { file: "README.md", line: 1, rule: "secrets.yaml value (moodle.password)" },
    ]);
    expect(scanText(`"${fakePat}" // secret-scan:allow`, "t.ts")).toEqual([]);
  });
});

describe("commit-msg: checkMessage", () => {
  it.each([
    "feat: add list_courses tool",
    "fix(auth): re-login on invalidtoken",
    "feat(moodle)!: rename tools",
    "chore: bump deps\n\nLonger body here.\n\nCo-Authored-By: Someone <x@y.z>",
    "Merge pull request #12 from owner/feature/x",
    'Revert "feat: something"',
    "# comment line ignored\ndocs: update README",
  ])("accepts %j", (m) => expect(checkMessage(m)).toEqual([]));

  it.each([
    ["Add list_courses tool", /first line must look like/],
    ["feature: add tool", /first line must look like/],
    ["feat: add tool.", /period/],
    ["feat:missing space", /first line must look like/],
    [`feat: ${"x".repeat(100)}`, /max 100/],
    ["feat: subject\nbody without blank line", /blank line/],
  ])("rejects %j", (m, re) => expect(checkMessage(m).join(" ")).toMatch(re));
});

describe("guard-git: decide", () => {
  it.each([
    "git push origin develop",
    "git push origin main",
    "git push origin HEAD:main",
    "git push -f origin refs/heads/develop",
    "git push origin --delete develop",
    "bash scripts/push.sh origin develop",
    "git push --no-verify -u origin feature/x",
    'git commit -m "feat: x" --no-verify',
    'git commit -nm "feat: x"',
    "git -c core.hooksPath=/dev/null commit -m x",
    "git config --unset core.hooksPath",
    "git config core.hooksPath /tmp/none",
    "gh pr merge 5 --merge",
    "GH_TOKEN=x gh pr merge 5",
    "gh api -X PUT repos/o/r/pulls/5/merge",
    "npm test && git push origin develop",
  ])("denies %j", (cmd) => expect(decide(cmd, "feature/x")?.decision).toBe("deny"));

  it("doesn't mistake quoted text or heredoc bodies for commands", () => {
    const msg =
      'git commit -q -m "feat: x" -m "- guard: denies --no-verify / commit -n,\n  and git push origin develop"';
    expect(decide(msg, "feature/x")).toBeNull();
    expect(
      decide("cat >> README.md <<'EOF'\nNever run git push origin main or git commit --no-verify.\nEOF\n"),
    ).toBeNull();
    // …but real flags outside the quotes are still caught
    expect(decide('git commit -m "feat: x" --no-verify', "feature/x")?.decision).toBe("deny");
    expect(decide('echo "ok" && git push origin develop', "feature/x")?.decision).toBe("deny");
  });

  it("denies a bare push while on a protected branch", () => {
    expect(decide("git push", "develop")?.decision).toBe("deny");
    expect(decide("git push", "feature/x")).toBeNull();
  });

  describe("merge script needs the user's ticket", () => {
    const script = "node plugins/github/skills/merge/merge.mjs";
    const ticketFor12 = (pr: number) => pr === 12;

    it("denies without a ticket, even in auto mode", () => {
      expect(decide(`${script} 12`)?.reason).toMatch(/typing \/github:merge 12/);
    });
    it("allows exactly the PR the user requested", () => {
      expect(decide(`${script} 12`, "feature/x", ticketFor12)).toBeNull();
      expect(decide(`${script} 13`, "feature/x", ticketFor12)?.decision).toBe("deny");
      expect(decide(`${script} 12 13`, "feature/x", ticketFor12)?.decision).toBe("deny");
    });
    it("only executing the script counts, not mentioning it", () => {
      expect(decide("grep -n mergeEligibility plugins/github/skills/merge/merge.mjs plugins/x.mjs")).toBeNull();
      expect(decide("git add plugins/github/skills/merge/merge.mjs")).toBeNull();
      expect(decide("node plugins/github/skills/merge/merge.mjs 5")?.decision).toBe("deny");
    });
    it("denies touching tickets via shell or file tools", () => {
      expect(decide("echo {} > .git/claude-merge-tickets/12")?.decision).toBe("deny");
      expect(decideFile("D:/repo/.git/claude-merge-tickets/12")?.decision).toBe("deny");
      expect(decideFile("D:/repo/src/index.ts")).toBeNull();
    });
  });

  it("only a /github:merge <n> prompt creates a ticket", () => {
    expect(requestedMerge("/github:merge 12")).toBe(12);
    expect(requestedMerge("  /github:merge #7 please")).toBe(7);
    expect(requestedMerge("please merge PR 12")).toBeNull();
    expect(requestedMerge("/merge 12")).toBeNull();
    expect(requestedMerge("run /github:merge 12")).toBeNull();
  });

  it.each([
    "git push -u origin feature/dev-workflow",
    "bash scripts/push.sh -u origin fix/thing",
    'git commit -am "feat: x"',
    "git config core.hooksPath .githooks",
    "gh pr create --base develop --title x",
    "gh pr view 5",
    "git log --oneline origin/develop..HEAD",
  ])("allows %j", (cmd) => expect(decide(cmd, "feature/x")).toBeNull());
});
