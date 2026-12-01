import { describe, expect, it } from "vitest";
import { redact, registerSecret } from "../../src/log.js";
import { MoodleClient } from "../../src/moodle/client.js";
import { MoodleError, mapMoodleError } from "../../src/moodle/errors.js";
import { fakeFetch } from "../helpers.js";

const noSleep = async () => {};

function client(fetch: typeof globalThis.fetch, token: string | null = "tok123456") {
  return new MoodleClient({
    url: "https://mdl.example.test/",
    getToken: () => token,
    fetch,
    sleep: noSleep,
    lang: "en",
  });
}

describe("MoodleClient.call", () => {
  it("posts wstoken, function and flattened params; returns JSON", async () => {
    const { fetch, calls } = fakeFetch({ core_course_get_contents: () => [{ id: 1, name: "Тема 1" }] });
    const res = await client(fetch).call("core_course_get_contents", { courseid: 7 });
    expect(res).toEqual([{ id: 1, name: "Тема 1" }]);
    const call = calls[0]!;
    expect(call.url).toBe(
      "https://mdl.example.test/webservice/rest/server.php?moodlewsrestformat=json&wsfunction=core_course_get_contents",
    );
    expect(call.body.get("wstoken")).toBe("tok123456");
    expect(call.body.get("courseid")).toBe("7");
    expect(call.body.get("moodlewslang")).toBe("en");
  });

  it("throws AUTH_REQUIRED without a token, without calling Moodle", async () => {
    const { fetch, calls } = fakeFetch({});
    await expect(client(fetch, null).call("x")).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    expect(calls).toHaveLength(0);
  });

  it("maps Moodle exception payloads (HTTP 200) to typed errors", async () => {
    const { fetch } = fakeFetch({
      a: () => ({ exception: "moodle_exception", errorcode: "invalidtoken", message: "Invalid token" }),
      b: () => ({
        exception: "webservice_access_exception",
        errorcode: "accessexception",
        message: "Access control exception",
      }),
      c: () => ({
        exception: "invalid_parameter_exception",
        errorcode: "invalidparameter",
        message: "Invalid parameter value detected",
      }),
    });
    const c = client(fetch);
    await expect(c.call("a")).rejects.toMatchObject({ code: "AUTH_REQUIRED", moodleCode: "invalidtoken" });
    await expect(c.call("b")).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await expect(c.call("c")).rejects.toMatchObject({ code: "INVALID_PARAMETER" });
  });

  it("retries 5xx and then succeeds", async () => {
    let n = 0;
    const { fetch, calls } = fakeFetch({
      f: () => (++n < 3 ? new Response("oops", { status: 503 }) : { ok: true }),
    });
    await expect(client(fetch).call("f")).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(3);
  });

  it("gives up after the retry budget with NETWORK_ERROR", async () => {
    const { fetch, calls } = fakeFetch({ f: () => new Response("down", { status: 502 }) });
    await expect(client(fetch).call("f")).rejects.toMatchObject({ code: "NETWORK_ERROR" });
    expect(calls).toHaveLength(4); // 1 + 3 retries
  });

  it("does not retry non-retryable errors", async () => {
    const { fetch, calls } = fakeFetch({ f: () => ({ exception: "x", errorcode: "nopermissions", message: "no" }) });
    await expect(client(fetch).call("f")).rejects.toBeInstanceOf(MoodleError);
    expect(calls).toHaveLength(1);
  });

  it("detects the HTML maintenance page", async () => {
    const { fetch } = fakeFetch({ f: () => new Response("<html>Сайт на обслуговуванні</html>") });
    const c = new MoodleClient({ url: "https://x.test", getToken: () => "t", fetch, sleep: noSleep, retries: 0 });
    await expect(c.call("f")).rejects.toMatchObject({ code: "MAINTENANCE" });
  });

  it("returns null for empty bodies (void functions)", async () => {
    const { fetch } = fakeFetch({ f: () => new Response("") });
    await expect(client(fetch).call("f")).resolves.toBeNull();
  });
});

describe("errors and redaction", () => {
  it("maps invalidlogin from token.php", () => {
    expect(mapMoodleError({ error: "Невірний логін", errorcode: "invalidlogin" }).code).toBe("INVALID_LOGIN");
  });

  it("redacts registered secrets and token params", () => {
    registerSecret("supersecrettoken");
    expect(redact("x supersecrettoken y")).toBe("x *** y");
    expect(redact("?wstoken=abc&password=p@ss&x=1")).toBe("?wstoken=***&password=***&x=1");
  });
});
