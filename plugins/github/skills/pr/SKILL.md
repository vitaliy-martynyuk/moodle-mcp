---
name: pr
description: Push the current feature branch through the push gate and open (or update) its pull request into develop, with a Conventional-Commit title, a summary and a test plan. Never merges. Use when work on a branch is committed and ready for review, or when the user asks to open/update a PR.
allowed-tools: Bash(node plugins/github/skills/pr/pr.mjs:*) Bash(git log:*) Bash(git diff:*) Bash(node plugins/tooling/skills/verify/verify.mjs:*)
---

# /github:pr

Preconditions: you're on a work branch (not `main`/`develop`), everything is committed, and there are commits ahead
of `origin/develop`. The script refuses otherwise.

## Steps
1. Run `/tooling:verify` (all PASS). The push gate runs it again anyway, but a failure is cheaper to fix now.
2. Read what the PR contains: `git log --oneline origin/develop..HEAD` and `git diff --stat origin/develop...HEAD`.
3. Write the body to a temp file in the scratchpad (never in the repo):
   ```markdown
   ## Summary
   - what changed and why (2–5 bullets)

   ## Test plan
   - [x] /tooling:verify: all checks PASS (list notable ones)
   - [ ] anything that still needs a manual check
   ```
   The attribution line is appended automatically.
4. Run:
   ```bash
   node plugins/github/skills/pr/pr.mjs --title "feat(scope): subject" --body-file <file> [--draft]
   ```
   - The title must be a Conventional Commit header, like the commits.
   - It pushes with the write token (the **pre-push gate** runs the full verification; any FAIL stops the push), then
     creates the PR into `develop` or updates the open one for this branch.
5. Report the PR URL. **Stop there.** Never merge. Only the user merges, or `/github:merge` when the user types it.

If the push is rejected, show which gate step failed, fix it (with the user's agreement), commit, and run again.
