/**
 * Flattens nested params into Moodle's REST form encoding:
 *   { courseids: [1, 2], options: [{ name: "x", value: 1 }] }
 *   → courseids[0]=1&courseids[1]=2&options[0][name]=x&options[0][value]=1
 * Booleans become 1/0 and null/undefined are skipped, as Moodle expects.
 */
export type ParamValue = string | number | boolean | null | undefined | ParamValue[] | { [k: string]: ParamValue };

export function flattenParams(params: Record<string, ParamValue>, prefix = ""): [string, string][] {
  const out: [string, string][] = [];
  for (const [key, value] of Object.entries(params)) {
    const name = prefix ? `${prefix}[${key}]` : key;
    appendValue(out, name, value);
  }
  return out;
}

function appendValue(out: [string, string][], name: string, value: ParamValue): void {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) appendValue(out, `${name}[${i}]`, v);
  } else if (typeof value === "object") {
    out.push(...flattenParams(value, name));
  } else if (typeof value === "boolean") {
    out.push([name, value ? "1" : "0"]);
  } else {
    out.push([name, String(value)]);
  }
}

export function toFormBody(params: Record<string, ParamValue>): URLSearchParams {
  return new URLSearchParams(flattenParams(params));
}
