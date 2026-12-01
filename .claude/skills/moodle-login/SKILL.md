---
name: moodle-login
description: Check or establish the student's sign-in to the KNTU Moodle (mdl.kntu.net.ua), and sign out on request. Use before any other Moodle skill when unsure whether the session works, whenever a Moodle tool returns AUTH_REQUIRED, or when the user asks to log in / log out / "who am I on Moodle".
allowed-tools: mcp__kntu-moodle__auth_status mcp__kntu-moodle__login mcp__kntu-moodle__whoami
---

# Moodle sign-in

Tool pool: `auth_status`, `login`, `whoami`, `logout`. `logout` is deliberately **not** pre-approved,
so the user is asked before the token is removed.

Credentials come from **`secrets.yaml`** (`moodle.username`, `moodle.password`). The server reads them
itself when `MOODLE_SECRETS_FILE` is set, which is the case in the project `.mcp.json`. **You never see,
pass, or ask for the password.** The `login` tool takes no arguments.

## Check the session
1. Call `auth_status`. It never fails.
2. If `signedIn` is true, report "Signed in as <fullname>" and stop.

## Sign in (when `signedIn` is false)
1. Call `login`.
   - `method: "already_signed_in"` or `"secrets"` → signed in. Report the name and stop.
   - `method: "cli"` → no secrets file is configured. Tell the user to fill in `moodle.username` /
     `moodle.password` in `secrets.yaml` (values quoted). Alternatively, they can run the returned `command` in a terminal.
2. On errors:
   - `CREDENTIALS_MISSING` → `secrets.yaml` is missing or the moodle fields are empty. Ask the user to fill them in.
   - `INVALID_LOGIN` → the username or password in `secrets.yaml` is wrong. Ask the user to correct it.
     **Do not retry** in a loop, because repeated failures can lock the Moodle account.
   - `NETWORK_ERROR` / `MAINTENANCE` → the site is unreachable or in maintenance. Try later.
3. **Never ask the user to type their password into the chat.** If they paste one anyway, tell them to
   put it in `secrets.yaml` instead, and suggest changing it.

Other Moodle tools also re-sign-in automatically when the token expires, so calling this skill is
rarely needed mid-task. The exception is after an explicit `logout`: automatic sign-in stays off until
`login` is called again.

## Who am I
Call `whoami` for the profile (name, username, user id, site, language, Moodle release).

## Sign out (only when the user asks)
Call `logout`. If it reports that `MOODLE_TOKEN` is set in the environment, tell the user to remove it
from the MCP server configuration as well.

## When used inside an agent
Report one line: `signed in as <fullname>` or `not signed in: <code> <reason>`. Do not continue to
other Moodle skills while signed out. Return to the caller and let it decide.
