---
name: moodle-login
description: Check or establish the student's sign-in to the KNTU Moodle (mdl.kntu.net.ua), and sign out on request. Use before any other Moodle skill when unsure whether the session works, whenever a Moodle tool returns AUTH_REQUIRED, or when the user asks to log in / log out / "who am I on Moodle".
allowed-tools: mcp__kntu-moodle__auth_status mcp__kntu-moodle__login mcp__kntu-moodle__whoami
---

# Moodle sign-in

Tool pool: `auth_status`, `login`, `whoami`, and `logout`. `logout` is deliberately **not** pre-approved,
so the user is asked before the token is removed.

## Check the session
1. Call `auth_status`. It never fails.
2. If `signedIn` is true, report "Signed in as <fullname>" and stop. The caller can continue with its next skill.

## Sign in (when `signedIn` is false)
1. Call `login`.
   - `method: "already_signed_in"` → done.
   - `method: "cli"` → show the user the returned `command` and ask them to run it in a terminal.
     It prompts for their Moodle username and password. Only the resulting token is saved.
2. **Never ask the user to type their password into the chat, and never pass a password to any tool.**
   If they paste one anyway, tell them not to and suggest changing it.
3. After the user says they ran it, call `auth_status` again to confirm. The running server picks up
   the new token automatically, so no restart is needed.
4. If it still says signed out:
   - `INVALID_LOGIN` → the username or password was wrong. They can retry the command.
   - `NETWORK_ERROR` / `MAINTENANCE` → the site is unreachable or in maintenance. Try later.

## Who am I
Call `whoami` for the profile (name, username, user id, site, language, Moodle release).

## Sign out (only when the user asks)
Call `logout`. If it reports that `MOODLE_TOKEN` is set in the environment, tell the user to remove it
from the MCP server configuration as well.

## When used inside an agent
Report one line: `signed in as <fullname>` or `not signed in: <reason>`. Do not continue to other
Moodle skills while signed out. Return to the caller and let it decide.
