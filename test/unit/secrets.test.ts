import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { redact } from "../../src/log.js";
import { readMoodleCredentials } from "../../src/secrets.js";
import { tempHome } from "../helpers.js";

async function secretsFile(content: string): Promise<string> {
  const file = path.join(await tempHome(), "secrets.yaml");
  await writeFile(file, content);
  return file;
}

describe("readMoodleCredentials", () => {
  it("reads quoted values, including YAML-special characters", async () => {
    const file = await secretsFile(
      `moodle:\n  username: "student.1"\n  password: "p#ss: 'w0rd' \\"x\\""\ngithub:\n  readToken: "abc"\n`,
    );
    await expect(readMoodleCredentials(file)).resolves.toEqual({ username: "student.1", password: `p#ss: 'w0rd' "x"` });
  });

  it("accepts numeric (unquoted) values as text", async () => {
    const file = await secretsFile(`moodle:\n  username: 20231234\n  password: 987654\n`);
    await expect(readMoodleCredentials(file)).resolves.toEqual({ username: "20231234", password: "987654" });
  });

  it("registers the password for redaction", async () => {
    const file = await secretsFile(`moodle:\n  username: "u"\n  password: "VerySecret-42"\n`);
    await readMoodleCredentials(file);
    expect(redact("oops VerySecret-42 leaked")).toBe("oops *** leaked");
  });

  it.each([
    ["empty values", `moodle:\n  username: ""\n  password: ""\n`],
    ["no moodle section", `github:\n  readToken: "x"\n`],
    ["empty file", ``],
  ])("CREDENTIALS_MISSING for %s", async (_label, content) => {
    await expect(readMoodleCredentials(await secretsFile(content))).rejects.toMatchObject({
      code: "CREDENTIALS_MISSING",
    });
  });

  it("CREDENTIALS_MISSING for a missing file", async () => {
    await expect(readMoodleCredentials(path.join(await tempHome(), "nope.yaml"))).rejects.toMatchObject({
      code: "CREDENTIALS_MISSING",
    });
  });

  it("does not echo file contents on a YAML syntax error", async () => {
    const file = await secretsFile(`moodle:\n  password: "unterminated-SECRETVALUE\n  x: [\n`);
    const err = await readMoodleCredentials(file).catch((e: Error) => e);
    expect(err).toMatchObject({ code: "CREDENTIALS_MISSING" });
    expect(String((err as Error).message)).not.toContain("SECRETVALUE");
  });
});
