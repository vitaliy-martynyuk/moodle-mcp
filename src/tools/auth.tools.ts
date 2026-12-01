import { z } from "zod";
import type { Session } from "../auth/session.js";
import { type AnyToolDefinition, defineTool } from "./registry.js";

/** What the model should do to get signed in, given how the server is configured. */
function signInHint(session: Session): string {
  return session.canLogin
    ? "Call the `login` tool: it signs in with the credentials configured in secrets.yaml."
    : "No secrets file is configured: the user must set MOODLE_SECRETS_FILE to a secrets.yaml with moodle.username/password.";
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
    username: z.string().optional(),
    fullname: z.string().optional(),
    userid: z.number().optional(),
    reason: z.string().optional(),
  },
  async handler(_args, { session }) {
    const s = await session.status();
    const text = s.signedIn
      ? `Signed in to ${s.url} as **${s.fullname}** (${s.username}, id ${s.userid}).`
      : `Not signed in to ${s.url}. ${s.reason ?? ""}\n${signInHint(session)}`;
    return { text, data: s };
  },
});

export const login = defineTool({
  name: "login",
  title: "Sign in to Moodle",
  description:
    "Sign the user in to the KNTU Moodle with the credentials stored in secrets.yaml (read by the server; " +
    "the password never appears in arguments or output). Takes no arguments: never pass or ask for a password. " +
    "Errors: CREDENTIALS_MISSING (secrets.yaml not set up), INVALID_LOGIN (wrong credentials, do not retry).",
  kind: "auth",
  wsFunctions: [],
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: {},
  outputSchema: {
    signedIn: z.boolean(),
    method: z.enum(["already_signed_in", "secrets"]),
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
    // Errors (CREDENTIALS_MISSING, INVALID_LOGIN, NETWORK_ERROR…) surface as tool errors with their code.
    const info = await session.login();
    return {
      text: `Signed in as **${info.fullname}** (${info.username}) using the credentials from secrets.yaml.`,
      data: { signedIn: true, method: "secrets" as const, username: info.username, fullname: info.fullname },
    };
  },
});

export const logout = defineTool({
  name: "logout",
  title: "Sign out of Moodle",
  description:
    "Forget the stored Moodle token on this computer and stop automatic re-login until `login` is called again. " +
    "Only use when the user asks to sign out.",
  kind: "auth",
  wsFunctions: [],
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  inputSchema: {},
  outputSchema: { removed: z.boolean() },
  async handler(_args, { session }) {
    const r = await session.logout();
    const text = r.removed ? "Signed out: the stored token was removed." : "No stored token to remove.";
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
