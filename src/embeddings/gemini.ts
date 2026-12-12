import { config, requireGeminiKey } from "../config.ts";

/**
 * Week 6 — Gemini embedding client (plain fetch, no SDK). Used when
 * EMBED_PROVIDER=gemini (the default); client.ts is the API the rest of the
 * code calls, and it adds the task prefixes and normalizes the vectors.
 *
 * Model: gemini-embedding-2 by default (task given as a text prefix).
 * gemini-embedding-001 is also supported (it uses taskType instead).
 *
 * Free tier: ~1,000 embeddings per day, plus per-minute token and request
 * limits. Every request goes through a sliding-window limiter, 429s are
 * retried using the server's suggested delay, and a per-day quota error is
 * surfaced as DailyQuotaError so the indexer can stop cleanly and resume later.
 */

const API_BASE = "https://generativelanguage.googleapis.com/v1beta";

// Free-tier defaults with headroom; raise these if you're on a paid tier.
// Read per call so a .env loaded after import still applies.
const tpmLimit = () => config.embeddings.tokensPerMinute;
const rpmLimit = () => config.embeddings.requestsPerMinute;

export class DailyQuotaError extends Error {}

const roughTokens = (text: string) => Math.ceil(text.length / 4) + 4;

// ---------------------------------------------------------------------------
// Sliding-window rate limiter (per process)
// ---------------------------------------------------------------------------
const window: { t: number; tokens: number }[] = [];

async function waitForCapacity(tokens: number) {
  for (;;) {
    const now = Date.now();
    while (window.length && now - window[0]!.t > 60_000) window.shift();
    const used = window.reduce((s, w) => s + w.tokens, 0);
    if (window.length < rpmLimit() && (used + tokens <= tpmLimit() || window.length === 0)) {
      window.push({ t: now, tokens });
      return;
    }
    const waitMs = window.length ? 60_000 - (now - window[0]!.t) + 50 : 1000;
    await sleep(Math.max(250, waitMs));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function parseRetryDelayMs(body: any): number | null {
  const details: any[] = body?.error?.details ?? [];
  const info = details.find((d) => String(d["@type"] ?? "").endsWith("RetryInfo"));
  const m = String(info?.retryDelay ?? "").match(/^([\d.]+)s$/);
  return m ? Math.ceil(Number(m[1]) * 1000) : null;
}

function isDailyQuota(body: any): boolean {
  const details: any[] = body?.error?.details ?? [];
  return details.some((d) =>
    (d.violations ?? []).some((v: any) => /PerDay/i.test(String(v.quotaId ?? v.quotaMetric ?? ""))),
  );
}

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

/**
 * Embed already-formatted texts (task prefixes added by client.ts) in one
 * batchEmbedContents call. Returns the raw vectors and the token count.
 */
export async function geminiEmbedRaw(
  texts: string[],
  kind: "query" | "question" | "document",
  model: string,
  dims: number,
): Promise<{ values: number[][]; tokens: number }> {
  const apiKey = requireGeminiKey();
  const estTokens = texts.reduce((s, t) => s + roughTokens(t), 0);
  const embedConfig: Record<string, unknown> = { outputDimensionality: dims };
  if (!model.startsWith("gemini-embedding-2")) {
    embedConfig.taskType =
      kind === "query" ? "RETRIEVAL_QUERY" : kind === "question" ? "QUESTION_ANSWERING" : "RETRIEVAL_DOCUMENT";
  }
  const body = JSON.stringify({
    requests: texts.map((text) => ({
      model: `models/${model}`,
      content: { parts: [{ text }] },
      embedContentConfig: embedConfig,
    })),
  });

  for (let attempt = 0; ; attempt++) {
    await waitForCapacity(estTokens);
    const res = await fetch(`${API_BASE}/models/${model}:batchEmbedContents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body,
    });
    const json: any = await res.json().catch(() => ({}));

    if (res.ok) {
      const values = ((json.embeddings ?? []) as any[]).map((e) => e.values as number[]);
      return { values, tokens: Number(json.usageMetadata?.promptTokenCount ?? estTokens) };
    }

    const retryable = res.status === 429 || res.status >= 500;
    if (res.status === 429 && isDailyQuota(json)) {
      throw new DailyQuotaError(
        "Gemini daily embedding quota reached (free tier: ~1,000/day). Re-run tomorrow; indexing resumes where it stopped.",
      );
    }
    if (!retryable || attempt >= 8) {
      const msg = json?.error?.message ?? res.statusText;
      throw new Error(`Gemini embeddings ${res.status}: ${msg}`);
    }
    const delay = parseRetryDelayMs(json) ?? Math.min(120_000, 5_000 * 2 ** attempt);
    console.warn(`  Gemini ${res.status}; retrying in ${Math.round(delay / 1000)}s (attempt ${attempt + 1})`);
    await sleep(delay);
  }
}
