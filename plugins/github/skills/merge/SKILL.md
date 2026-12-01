---
name: merge
description: Merge one pull request (feature → develop, or the release develop → main) after checking CI and mergeability. Only the user can invoke this, by typing /github:merge <PR#>.
disable-model-invocation: true
---

# /github:merge <PR#>

Merging is manual. The user invoking this skill **is** the explicit request, for **that one PR**. Never use it for
other PRs, never on your own initiative, and never treat this request as approval for future merges.

1. Take the PR number from the user's message. If none was given, ask. Don't pick one.
2. Run:
   ```bash
   node plugins/github/skills/merge/merge.mjs <PR#>
   ```
   The Claude Code guard lets this run **only for the PR named in the user's `/github:merge <PR#>` prompt**. A
   hook records a single-use ticket from what the user typed, valid for 15 minutes. Without it the command is denied.
   The script itself refuses unless:
   - the PR is open, not a draft, and mergeable (no conflicts);
   - **every CI check passed** (the `verify` workflow);
   - the direction is allowed: `feature/*`, `fix/*` … → `develop`, or `develop` → `main`.
3. It merge-commits (never squash or rebase), deletes the merged feature branch (never `develop`), and syncs local branches.
4. Report the result. If it refused, show the reasons. Don't try to work around them (no `gh pr merge`, no API calls; the
   guard blocks those anyway).
