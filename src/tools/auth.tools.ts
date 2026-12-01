import { z } from "zod";
import type { Session } from "../auth/session.js";
import { loginCommand } from "../cli/command.js";
import { defineTool, type AnyToolDefinition } from "./registry.js";

/** What the model should do to get signed in, given how the server is configured. */
function signInHint(session: Session): string {
  return session.canLoginFromSecrets
    ? "Call the `login` tool: it signs in with the credentials configured in secrets.yaml."
    : `To sign in, the user runs \`${loginCommand()}\` in a terminal.`;
}

export const authStatus = defineTool({
  name: "auth_status",
  title: "Moodle sign-in status",
  description:
    "Check whether the server is signed in to the KNTU Moodle (mdl.kntu.net.ua) and whether the token still works. " +
    "Call this first when unsure; it never fails. If signedIn is false, follow the returned instructions to sign in.",
  kind: "auth",
  wsFunctions: [],
  annotations: { readOnlyHint: true, idempotentHint: true },
  inputSchema: {},
  outputSchema: {
    signedIn: z.boolean(),
    url: z.string(),
    tokenSource: z.enum(["env", "store", "none"]),
    username: z.string().optional(),
    fullname: z.string().optional(),
    userid: z.number().optional(),
    reason: z.string().optional(),
  },
  async handler(_args, { session }) {
    const s = await session.status();
    const text = s.signedIn
      ? `Signed in to ${s.url} as **${s.fullname}** (${s.username}, id ${s.userid}). Token source: ${s.tokenSource}.`
      : `Not signed in to ${s.url}. ${s.reason ?? ""}\n${signInHint(session)}`;
    return { text, data: s };
  },
});

export const login = defineTool({
  name: "login",
  title: "Sign in to Moodle",
  description:
    "Sign the user in to the KNTU Moodle. If the server is configured with a secrets file, it signs in " +
    "automatically with the stored credentials, and the password never appears in arguments or output. Otherwise " +
    "it returns a terminal command for the user to run. Takes no arguments: never pass or ask for a password.",
  kind: "auth",
  wsFunctions: [],
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: {},
  outputSchema: {
    signedIn: z.boolean(),
    method: z.enum(["already_signed_in", "secrets", "cli"]),
    command: z.string().optional(),
    username: z.string().optional(),
    fullname: z.string().optional(),
  },
  async handler(_args, { session }) {
    const s = await session.status();
    if (s.signedIn) {
      return {
        text: `Already signed in as **${s.fullname}** (${s.username}).`,
        data: { signedIn: true, method: "already_signed_in" as const, username: s.username, fullname: s.fullname },
      };
    }
    if (session.canLoginFromSecrets) {
      // Errors (CREDENTIALS_MISSING, INVALID_LOGIN, NETWORK_ERROR…) surface as tool errors with their code.
      const info = await session.loginFromSecrets();
      return {
        text: `Signed in as **${info.fullname}** (${info.username}) using the credentials from secrets.yaml.`,
        data: { signedIn: true, method: "secrets" as const, username: info.username, fullname: info.fullname },
      };
    }
    return {
      text:
        `Not signed in, and no secrets file is configured. Ask the user to add moodle.username/password to ` +
        `secrets.yaml and set MOODLE_SECRETS_FILE, or to run this in a terminal (only the token is stored):\n\n` +
        `    ${loginCommand()}\n\nThen call auth_status to confirm.`,
      data: { signedIn: false, method: "cli" as const, command: loginCommand() },
    };
  },
});

export const logout = defineTool({
  name: "logout",
  title: "Sign out of Moodle",
  description: "Forget the stored Moodle token on this computer. Only use when the user asks to sign out.",
  kind: "auth",
  wsFunctions: [],
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  inputSchema: {},
  outputSchema: { removed: z.boolean(), note: z.string().optional() },
  async handler(_args, { session }) {
    const r = await session.logout();
    const text = (r.removed ? "Signed out: the stored token was removed." : "No stored token to remove.") + (r.note ? `\n${r.note}` : "");
    return { text, data: r };
  },
});

export const whoami = defineTool({
  name: "whoami",
  title: "Current Moodle user",
  description:
    "Get the signed-in student's profile and site details: full name, username, user id, site name, " +
    "language, Moodle release, and how many web-service functions the token may call.",
  kind: "read",
  wsFunctions: ["core_webservice_get_site_info"],
  annotations: { idempotentHint: true },
  inputSchema: {},
  outputSchema: {
    userid: z.number(),
    username: z.string(),
    fullname: z.string(),
    lang: z.string(),
    sitename: z.string(),
    siteurl: z.string(),
    release: z.string().optional(),
    timezone: z.string().optional(),
    functionCount: z.number(),
  },
  async handler(_args, { session }) {
    const i = await session.getSiteInfo();
    const data = {
      userid: i.userid,
      username: i.username,
      fullname: i.fullname,
      lang: i.lang,
      sitename: i.sitename,
      siteurl: i.siteurl,
      ...(i.release ? { release: i.release } : {}),
      ...(i.timezone ? { timezone: i.timezone } : {}),
      functionCount: i.functions.length,
    };
    const text = [
      `**${i.fullname}** (${i.username}, user id ${i.userid})`,
      `Site: ${i.sitename} — ${i.siteurl}`,
      `Language: ${i.lang}${i.release ? ` · Moodle ${i.release}` : ""}${i.timezone ? ` · TZ ${i.timezone}` : ""}`,
      `Web-service functions available to this token: ${i.functions.length}`,
    ].join("\n");
    return { text, data };
  },
});

export const authTools: AnyToolDefinition[] = [authStatus, login, logout, whoami];
