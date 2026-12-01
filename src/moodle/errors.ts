/** Stable error codes surfaced to tools, skills and agents. */
export type ErrorCode =
  | "AUTH_REQUIRED" // no token, or token invalid/expired → run the moodle:login skill
  | "INVALID_LOGIN" // wrong username/password at /login/token.php
  | "CREDENTIALS_MISSING" // no usable moodle.username/password in the secrets file
  | "NOT_ALLOWED" // the student's role/token can't do this
  | "INVALID_PARAMETER" // the caller passed something Moodle rejected (fixable by the model)
  | "MAINTENANCE" // site in maintenance mode
  | "NETWORK_ERROR" // timeout, DNS, 5xx after retries
  | "MOODLE_ERROR"; // anything else Moodle reported

export class MoodleError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    /** Raw Moodle errorcode, e.g. "invalidtoken". */
    public readonly moodleCode?: string,
    /** True when retrying the same request may succeed. */
    public readonly retryable = false,
  ) {
    super(message);
    this.name = "MoodleError";
  }
}

const AUTH_CODES = new Set([
  "invalidtoken",
  "requireloginerror",
  "usernotfullysetup",
  "invalidsesskey",
  "forcepasswordchangenotice",
]);
const PERMISSION_CODES = new Set([
  "accessexception",
  "nopermissions",
  "servicenotavailable",
  "webservicesnotenabled",
  "enablewsdescription",
  "notingroup",
  "requireloginerror_guest",
]);
const MAINTENANCE_CODES = new Set(["sitemaintenance", "maintenancemodeisenabled"]);

/** Maps a Moodle exception payload (REST) or token.php error payload to a MoodleError. */
export function mapMoodleError(payload: {
  errorcode?: string;
  exception?: string;
  message?: string;
  error?: string;
}): MoodleError {
  const code = payload.errorcode ?? "";
  const message = payload.message ?? payload.error ?? "Unknown Moodle error";

  if (code === "invalidlogin") return new MoodleError("INVALID_LOGIN", "Invalid username or password.", code);
  if (AUTH_CODES.has(code))
    return new MoodleError(
      "AUTH_REQUIRED",
      `Moodle session is not valid (${code}). Sign in again with the moodle:login skill.`,
      code,
    );
  if (PERMISSION_CODES.has(code))
    return new MoodleError("NOT_ALLOWED", `Not available for this account: ${message}`, code);
  if (MAINTENANCE_CODES.has(code))
    return new MoodleError("MAINTENANCE", `The Moodle site is in maintenance mode: ${message}`, code, true);
  if (code === "invalidparameter" || payload.exception?.endsWith("invalid_parameter_exception"))
    return new MoodleError("INVALID_PARAMETER", `Moodle rejected the parameters: ${message}`, code);
  return new MoodleError("MOODLE_ERROR", message, code || payload.exception);
}

export function isMoodleErrorPayload(v: unknown): v is { errorcode?: string; exception?: string; message?: string } {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    ("exception" in v || ("errorcode" in v && "message" in v))
  );
}
