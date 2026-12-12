import dotenv from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Every setting in one place. Modules read `config` instead of process.env.
 *
 * Where values come from, highest priority first:
 *   1. the project's .env file (repo root)
 *   2. the process environment
 *   3. the defaults below
 *
 * The .env file wins over the process environment on purpose: inside OpenClaw
 * the Gateway process can inherit unrelated MYSQL_* / GEMINI_* variables, and
 * this project's .env must not be overridden by them. The file is parsed into
 * our own map; process.env is never modified, so OpenClaw is unaffected.
 *
 * Values are read when accessed (getters), so loading the .env later, as the
 * OpenClaw plugin does once it knows its install folder, still takes effect.
 */

let fileEnv: Record<string, string> = {};
let loadedEnvPath: string | null = null;

/** Load (or reload) a .env file. Returns false if it doesn't exist. */
export function loadEnvFile(path: string | null | undefined): boolean {
  if (!path || !existsSync(path)) return false;
  fileEnv = dotenv.parse(readFileSync(path));
  loadedEnvPath = path;
  return true;
}

/** Path of the .env that is in effect, or null if none was found. */
export function envFilePath(): string | null {
  return loadedEnvPath;
}

/** The repo-root .env next to this source tree (null if it can't be located). */
function defaultEnvPath(): string | null {
  try {
    return fileURLToPath(new URL("../.env", import.meta.url));
  } catch {
    return null;
  }
}

// Scripts and tests: IDX_ENV_PATH, else <repo>/.env, else ./.env.
// The OpenClaw plugin calls loadEnvFile() again with its real install path,
// because OpenClaw runs a copy of the code from its own temp folder.
loadEnvFile(process.env.IDX_ENV_PATH) || loadEnvFile(defaultEnvPath()) || loadEnvFile(".env");

function get(name: string): string | undefined {
  const v = fileEnv[name] ?? process.env[name];
  return v === "" ? undefined : v;
}

function num(name: string, fallback: number): number {
  const raw = get(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${raw}"`);
  return n;
}

export const config = {
  get mysql() {
    return {
      host: get("MYSQL_HOST") || "127.0.0.1",
      port: num("MYSQL_PORT", 3306),
      user: get("MYSQL_USER") || "root",
      password: fileEnv.MYSQL_PASSWORD ?? process.env.MYSQL_PASSWORD ?? "",
      database: get("MYSQL_DATABASE") || "idx_exchange",
    };
  },
  get market() {
    // Optional YYYY-MM-DD that pins the end of market-stats windows.
    return { anchorDate: get("MARKET_ANCHOR_DATE") ?? null };
  },
  get embeddings() {
    // "gemini" (Google API, free tier limited to ~1,000 embeddings/day) or
    // "ollama" (EmbeddingGemma running locally, no quota).
    const provider = (get("EMBED_PROVIDER") || "gemini").toLowerCase();
    if (provider !== "gemini" && provider !== "ollama") {
      throw new Error(`EMBED_PROVIDER must be "gemini" or "ollama", got "${provider}"`);
    }
    return {
      provider: provider as "gemini" | "ollama",
      model:
        provider === "ollama"
          ? get("OLLAMA_EMBED_MODEL") || "embeddinggemma-2:270m"
          : get("GEMINI_EMBED_MODEL") || "gemini-embedding-2",
      dims: num("EMBED_DIMS", 768),
      maxRemarkChars: num("EMBED_MAX_REMARK_CHARS", 1000),
      ollamaUrl: (get("OLLAMA_URL") || "http://127.0.0.1:11434").replace(/\/+$/, ""),
      // Gemini free-tier pacing (ignored for Ollama).
      tokensPerMinute: num("EMBED_TPM", 25_000),
      requestsPerMinute: num("EMBED_RPM", 90),
      requestsPerDay: num("EMBED_RPD", 1_000),
    };
  },
  get email() {
    // Week 11. With EMAIL_USER + EMAIL_PASSWORD (a Gmail App Password) approved emails go out
    // through Gmail; without them they are written to the outbox folder as .eml files.
    const transport = (get("EMAIL_TRANSPORT") || "auto").toLowerCase();
    if (transport !== "auto" && transport !== "gmail" && transport !== "outbox") {
      throw new Error(`EMAIL_TRANSPORT must be "auto", "gmail" or "outbox", got "${transport}"`);
    }
    const user = get("EMAIL_USER") ?? null;
    const repoRoot = loadedEnvPath ? dirname(loadedEnvPath) : process.cwd();
    return {
      transport: transport as "auto" | "gmail" | "outbox",
      user,
      from: get("EMAIL_FROM") ?? user ?? "IDX Exchange assistant <idx-assistant@localhost>",
      outboxDir: get("EMAIL_OUTBOX_DIR") ?? join(repoRoot, "outbox"),
      dailyLimit: num("EMAIL_DAILY_LIMIT", 20), // sends per user per 24 hours
      draftTtlMinutes: num("EMAIL_DRAFT_TTL_MIN", 60), // a draft must be approved within this
    };
  },
};

/**
 * The email password is only ever read here, by the transport. It is never
 * part of `config`, so it can't end up in a log line that prints settings.
 */
export function emailPassword(): string | null {
  const v = fileEnv.EMAIL_PASSWORD ?? process.env.EMAIL_PASSWORD;
  return v ? v.replace(/\s+/g, "") : null; // Google shows App Passwords in groups of four
}

export function requireGeminiKey(): string {
  const key = get("GEMINI_API_KEY");
  if (!key) throw new Error("GEMINI_API_KEY is not set in .env");
  return key;
}
