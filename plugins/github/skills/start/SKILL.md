---
name: start
description: Start new work on a fresh branch (feature/, fix/, chore/, docs/, refactor/, test/, ci/) created from the latest origin/develop. Use before making changes for a new feature or fix, or when the user says "start a branch for X". Uncommitted changes are carried over.
allowed-tools: Bash(node plugins/github/skills/start/start.mjs:*)
---

# /github:start

```bash
node plugins/github/skills/start/start.mjs <name>             # → feature/<name>
node plugins/github/skills/start/start.mjs fix/<name>         # or chore/, docs/, refactor/, test/, ci/
```

- Names are lowercase kebab-case and describe the change (`feature/moodle-courses`, `fix/token-refresh`).
- It fetches origin, fast-forwards local `develop`, and creates the branch from `origin/develop`.
- Uncommitted changes come along, so branching late is fine.
- One branch per feature. Never work on `main` or `develop`: the git hooks and the Claude Code guard refuse commits and pushes there.

Report the created branch. Next steps are usually: implement → `/tooling:verify` → commit → `/github:pr`.
