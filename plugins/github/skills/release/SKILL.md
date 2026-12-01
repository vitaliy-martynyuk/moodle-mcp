---
name: release
description: Prepare a release from develop into main. It drafts grouped release notes and a version, opens the version bump PR into develop (package.json), then opens the release PR develop → main. Never merges or tags. Use when the user asks to prepare/cut/propose a release or bump the version.
allowed-tools: Bash(node plugins/github/skills/release/release.mjs:*)
---

# /github:release

**Every release includes its version bump.** The bump goes in as its own PR into `develop` before the release PR.
The script refuses to open a release PR until `develop`'s `package.json` has the new version.

## Steps
1. **Draft** (read-only):
   ```bash
   node plugins/github/skills/release/release.mjs
   ```
   It shows the unreleased PRs (`origin/main..origin/develop`), the released version (`main`), `develop`'s version,
   a suggested next version (feat → minor, fix → patch, `!` → breaking; before 1.0 a breaking change bumps the minor),
   and grouped release notes. Version-bump PRs aren't listed. "Commits not via PR" means something reached develop
   without a PR. Point it out to the user.
2. Show the draft to the user and **agree on the version**.
3. **Bump PR** (skip if the draft says "Version bump done"):
   ```bash
   node plugins/github/skills/release/release.mjs --bump X.Y.Z
   ```
   It creates `chore/release-vX.Y.Z` from `origin/develop`, sets the version in `package.json` and `package-lock.json`,
   commits `chore(release): vX.Y.Z` (pre-commit gate), pushes (pre-push gate), opens the PR into `develop`, and
   switches back. The MCP server reads its version from `package.json`, so nothing else needs editing.
   **Stop:** the user merges the bump PR.
4. **Release PR**, after the bump is merged. Write the body (notes + `## Checklist` with "CI green on the release
   PR") to a scratchpad file, then:
   ```bash
   node plugins/github/skills/release/release.mjs --create --title "release: vX.Y.Z" --body-file <file>
   ```
   The title must match `develop`'s version. It opens the PR `develop → main` or updates the open one.
5. Report the URL and **stop**. The user merges it. Tags and GitHub Releases only when the user explicitly asks.
