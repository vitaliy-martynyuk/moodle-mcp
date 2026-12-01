import { promises as fs } from "node:fs";
import path from "node:path";

export interface StoredToken {
  /** Site root the token belongs to. */
  url: string;
  token: string;
  username: string;
  createdAt: string;
}

/**
 * Stores tokens per site in `<home>/tokens.json` with 0600 permissions.
 * Only the mobile-service token is kept: never passwords, never Moodle's `privatetoken`.
 *
 * NOTE: on Windows the file mode is not enforced. The file is protected by the
 * user-profile ACLs only. An OS-keychain backend is planned (ARCHITECTURE.md §11, phase 4).
 */
export class TokenStore {
  private readonly file: string;

  constructor(home: string) {
    this.file = path.join(home, "tokens.json");
  }

  get location(): string {
    return this.file;
  }

  async get(url: string): Promise<StoredToken | null> {
    const all = await this.readAll();
    return all[url] ?? null;
  }

  async set(entry: StoredToken): Promise<void> {
    const all = await this.readAll();
    all[entry.url] = entry;
    await this.writeAll(all);
  }

  /** Returns true if a token was removed. */
  async delete(url: string): Promise<boolean> {
    const all = await this.readAll();
    if (!(url in all)) return false;
    delete all[url];
    await this.writeAll(all);
    return true;
  }

  private async readAll(): Promise<Record<string, StoredToken>> {
    try {
      const raw = await fs.readFile(this.file, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object") return {};
      // Keep known fields only, so anything older versions stored (e.g. privatetoken) is dropped on the next write.
      return Object.fromEntries(
        Object.entries(parsed as Record<string, StoredToken>).map(([k, v]) => [
          k,
          { url: v.url, token: v.token, username: v.username, createdAt: v.createdAt },
        ]),
      );
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw err;
    }
  }

  private async writeAll(all: Record<string, StoredToken>): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }
}
