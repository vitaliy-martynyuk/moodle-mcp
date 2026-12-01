---
name: status
description: Read-only overview of the repo's GitHub state. Shows the current branch, open PRs with CI and mergeability, PRs on develop not yet released to main, and local branches that can be cleaned up. Use when the user asks "what's open", "what's the PR status", "what's unreleased", or before preparing a release.
allowed-tools: Bash(node plugins/github/skills/status/status.mjs)
---

# /github:status

```bash
node plugins/github/skills/status/status.mjs
```

Read-only (read token). It shows:
- **Local:** current branch, uncommitted changes, upstream.
- **Open PRs:** for each, "ready to merge" or the exact reasons it isn't (CI pending or failing, conflicts, draft, wrong base).
- **Unreleased:** PRs merged into `develop` that aren't on `main` yet, which is what `/github:release` would ship.
- **Cleanup:** local branches already merged or deleted on GitHub. Suggest deleting them (`git branch -d <name>`),
  and only do it if the user agrees.

Summarise the output for the user. Never merge from here.
