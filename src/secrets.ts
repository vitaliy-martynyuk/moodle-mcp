import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { registerSecret } from "./log.js";
import { MoodleError } from "./moodle/errors.js";

export interface MoodleCredentials {
  username: string;
  password: string;
}

/**
 * Reads `moodle.username` / `moodle.password` from the secrets file (secrets.yaml).
 * Only used when MOODLE_SECRETS_FILE (or `login --secrets`) points at a file.
 * The password is registered for redaction as soon as it is read. It never reaches tool output,
 * logs or the model.
 */
export async function readMoodleCredentials(file: string): Promise<MoodleCredentials> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new MoodleError("CREDENTIALS_MISSING", `Secrets file not found: ${file}`);
    }
    throw new MoodleError("CREDENTIALS_MISSING", `Cannot read secrets file ${file}: ${(err as Error).message}`);
  }

  let doc: unknown;
  try {
    doc = parse(raw);
  } catch (err) {
    // Don't echo the YAML error: it can quote the offending line, which may contain a secret.
    throw new MoodleError("CREDENTIALS_MISSING", `Secrets file ${file} is not valid YAML.`);
  }

  const moodle = (doc as { moodle?: unknown } | null)?.moodle as { username?: unknown; password?: unknown } | undefined;
  const username = asText(moodle?.username);
  const password = asText(moodle?.password);
  registerSecret(password);
  if (!username || !password) {
    throw new MoodleError(
      "CREDENTIALS_MISSING",
      `Fill in moodle.username and moodle.password in ${file} (run the /tooling:sync-secrets skill to add missing fields).`,
    );
  }
  return { username, password };
}

/** YAML may parse an all-digit password or student id as a number. Accept that, as text. */
function asText(v: unknown): string {
  if (typeof v === "string") return v.trim() === "" ? "" : v;
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  return "";
}
