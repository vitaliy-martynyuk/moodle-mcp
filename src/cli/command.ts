import path from "node:path";

/**
 * The exact terminal command for signing in, based on how this process was started.
 * Before the package is published, `npx kntu-moodle-mcp` doesn't resolve, so point at the real entry file.
 */
export function loginCommand(): string {
  const entry = process.argv[1];
  if (entry && /index\.(js|ts)$/.test(entry)) {
    const runner = entry.endsWith(".ts") ? "npx tsx" : "node";
    return `${runner} "${path.resolve(entry)}" login`;
  }
  return "npx kntu-moodle-mcp login";
}
