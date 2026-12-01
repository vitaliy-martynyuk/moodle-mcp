import { authTools } from "./auth.tools.js";
import type { AnyToolDefinition } from "./registry.js";

/** Every tool the server knows about. The registry filters these per config/token. */
export const ALL_TOOLS: readonly AnyToolDefinition[] = [...authTools];
