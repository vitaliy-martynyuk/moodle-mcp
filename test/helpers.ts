import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Logger } from "../src/log.js";

export const silentLog: Logger = { error() {}, warn() {}, info() {}, debug() {} };

export async function tempHome(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "kntu-moodle-test-"));
}

export interface RecordedCall {
  url: string;
  body: URLSearchParams;
}

/**
 * Fake fetch routing by path + wsfunction. A handler returns a JSON value, a Response, or throws.
 */
export function fakeFetch(routes: Record<string, (body: URLSearchParams) => unknown>) {
  const calls: RecordedCall[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = new URLSearchParams(init?.body as URLSearchParams);
    calls.push({ url: url.toString(), body });
    const key = url.searchParams.get("wsfunction") ?? url.pathname;
    const handler = routes[key];
    if (!handler)
      return new Response(JSON.stringify({ exception: "x", errorcode: "invalidrecord", message: `no route ${key}` }));
    const result = handler(body);
    return result instanceof Response ? result : new Response(JSON.stringify(result));
  }) as typeof fetch;
  return { fetch: fn, calls };
}

export const SITE_INFO = {
  sitename: "Херсонський національний технічний університет",
  username: "student1",
  firstname: "Test",
  lastname: "Student",
  fullname: "Test Student",
  lang: "uk",
  userid: 42,
  siteurl: "https://mdl.example.test",
  release: "4.5.6+ (Build: 20250101)",
  functions: [
    { name: "core_webservice_get_site_info", version: "2024100700" },
    { name: "core_course_get_contents", version: "2024100700" },
  ],
};
