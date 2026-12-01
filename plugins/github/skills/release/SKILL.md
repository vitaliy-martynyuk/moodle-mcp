---
name: release
description: Prepare a release pull request from develop into main. It lists the PRs merged into develop since the last release, drafts grouped release notes and suggests the next version. Never merges or tags. Use when the user asks to prepare/cut/propose a release.
allowed-tools: Bash(node plugins/github/skills/release/release.mjs:*)
---

# /github:release

## Steps
1. Draft (read-only):
   ```bash
   node plugins/github/skills/release/release.mjs
   ```
   It shows the unreleased PRs (`origin/main..origin/develop`), release notes grouped as Features / Fixes / Docs / Other,
   and a suggested version (feat → minor, fix → patch, `!` → breaking; before 1.0 a breaking change bumps the minor).
   "Commits not via PR" means something reached develop without a PR. Point it out to the user.
2. Show the draft to the user. Agree on the version and edit the notes if needed.
3. Write the body (notes + `## Checklist` with "CI green on the release PR") to a scratchpad file, then:
   ```bash
   node plugins/github/skills/release/release.mjs --create --title "release: vX.Y.Z" --body-file <file>
   ```
   It opens the PR `develop → main`, or updates the open one.
4. Report the URL and **stop**. The user merges it. Don't bump `package.json`, tag, or create a GitHub Release
   unless the user explicitly asks. A version bump would be its own `chore/release-vX.Y.Z` branch and PR into develop.
